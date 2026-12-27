use jterm_core::{
    review_input::safe_inline_display,
    workflows::{
        load_all, render, search_path, DirSources, LoadOrder, PickerPolicy, SearchPathSpec,
        Workflow, WorkflowPicker, XdgEnvDirs, MAX_LOGGED_PATH_BYTES,
    },
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::WebviewWindow;
use tauri_terminal_frame_bridge::semantic::Attachment;
use uuid::Uuid;

use crate::local_sessions::{Counter, LocalSessions};

const PICKER_POLICY: PickerPolicy = PickerPolicy::new(15, false);

fn source_library() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("src-tauri belongs to the Aether project")
        .join("scripts/workflows")
}

fn cargo_profile(out: &Path) -> Option<&Path> {
    // Cargo uses either build/<package-hash>/out or build/<package>/<hash>/out.
    out.ancestors().find(|dir| dir.ends_with("build"))?.parent()
}

fn built_here(bin: &Path, profile: &Path) -> bool {
    // In the split layout the binary and build script have different hashes.
    bin == profile
        || bin == profile.join("deps")
        || (bin.ends_with("out")
            && bin.parent().and_then(Path::parent)
                == Some(profile.join("build").join(env!("CARGO_PKG_NAME")).as_path()))
}

fn search_spec(executable: Option<&Path>) -> SearchPathSpec {
    // Only binaries running from this build tree get the development tier.
    // Never scan the caller's working directory or a builder's checkout
    // from an installed copy.
    let dev = executable.and_then(Path::parent).and_then(|bin| {
        [env!("OUT_DIR"), env!("AETHER_WORKFLOW_BUILD_OUT")]
            .into_iter()
            .filter_map(|out| cargo_profile(Path::new(out)))
            .any(|profile| built_here(bin, profile))
            .then(source_library)
    });
    SearchPathSpec::for_app("aether", dev)
}

fn load_picker(paths: &[PathBuf]) -> WorkflowPicker {
    WorkflowPicker::new(load_all(paths, LoadOrder::Precedence), PICKER_POLICY)
}

fn config_directory() -> Option<PathBuf> {
    XdgEnvDirs
        .user_config_dir()
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join("aether/workflows"))
}

fn source_label(path: &Path, config: Option<&Path>) -> Option<String> {
    let filename = safe_inline_display(&path.file_name()?.to_string_lossy(), 120);
    let parent = path.parent()?;
    let label = if Some(parent) == config {
        "User config"
    } else if parent == source_library() {
        "Source example"
    } else {
        "Library"
    };
    Some(format!("{label} · {filename}"))
}

#[derive(Default)]
pub(crate) struct LocalWorkflows {
    catalog: Option<Catalog>,
}

struct Catalog {
    id: Uuid,
    owner: Attachment,
    prompt: Counter,
    picker: WorkflowPicker,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum LibraryRequest {
    Open { owner: Attachment, prompt: Counter },
    Search { catalog_id: Uuid, query: String },
    Select { catalog_id: Uuid, name: String },
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum LibraryView {
    Results {
        catalog_id: Uuid,
        empty: bool,
        total: usize,
        config_dir: Option<String>,
        rows: Vec<WorkflowRow>,
    },
    Fields {
        name: String,
        command: String,
        args: Vec<ArgumentField>,
    },
}

#[derive(Serialize)]
pub(crate) struct WorkflowRow {
    name: String,
    description: String,
    source: Option<String>,
    tags: Vec<String>,
}

#[derive(Serialize)]
pub(crate) struct ArgumentField {
    name: String,
    description: String,
    default: Option<String>,
}

#[tauri::command]
pub(crate) async fn local_workflow_library<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    state: tauri::State<'_, Arc<Mutex<LocalWorkflows>>>,
    request: LibraryRequest,
) -> Result<LibraryView, String> {
    crate::require_terminal_window(&window)?;
    crate::run_bridge(state.inner().clone(), move |workflows| {
        workflows.library(request)
    })
    .await
}

#[tauri::command]
pub(crate) async fn insert_local_workflow<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    state: tauri::State<'_, Arc<Mutex<LocalWorkflows>>>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    owner: Attachment,
    catalog_id: Uuid,
    name: String,
    values: HashMap<String, String>,
) -> Result<Option<String>, String> {
    crate::require_terminal_window(&window)?;
    let sessions = bridge.inner().clone();
    crate::run_bridge(state.inner().clone(), move |workflows| {
        // Keep catalog validation and admission together. Scanning the library
        // and rendering its command never hold the live PTY registry lock.
        let result = workflows.insert(catalog_id, &owner, &name, &values, |prompt, command| {
            sessions
                .lock()
                .map_err(|_| "Terminal session unavailable.")?
                .input(&owner, |bridge, epoch| {
                    bridge.insert_prompt_workflow(epoch, prompt, command)
                })
        });
        Ok(result.err())
    })
    .await
}

impl LocalWorkflows {
    fn library(&mut self, request: LibraryRequest) -> Result<LibraryView, String> {
        match request {
            LibraryRequest::Open { owner, prompt } => {
                let executable = std::env::current_exe().ok();
                let paths = search_path(&search_spec(executable.as_deref()), &XdgEnvDirs);
                let catalog = Catalog {
                    id: Uuid::new_v4(),
                    owner,
                    prompt,
                    picker: load_picker(&paths),
                };
                let view = catalog.results();
                self.catalog = Some(catalog);
                Ok(view)
            }
            LibraryRequest::Search { catalog_id, query } => {
                let catalog = self
                    .catalog
                    .as_mut()
                    .filter(|catalog| catalog.id == catalog_id)
                    .ok_or("Reopen Workflows to get the current library.")?;
                catalog.picker.set_query(query);
                Ok(catalog.results())
            }
            LibraryRequest::Select { catalog_id, name } => {
                let workflow = self.catalog(catalog_id)?.find(&name)?;
                Ok(LibraryView::Fields {
                    name,
                    command: workflow.command.clone(),
                    args: workflow
                        .args
                        .iter()
                        .map(|arg| ArgumentField {
                            name: arg.name.clone(),
                            description: arg.description.clone(),
                            default: arg.default.clone(),
                        })
                        .collect(),
                })
            }
        }
    }

    fn catalog(&self, id: Uuid) -> Result<&Catalog, String> {
        self.catalog
            .as_ref()
            .filter(|catalog| catalog.id == id)
            .ok_or_else(|| "Reopen Workflows to get the current library.".into())
    }

    fn insert(
        &mut self,
        id: Uuid,
        owner: &Attachment,
        name: &str,
        values: &HashMap<String, String>,
        enqueue: impl FnOnce(Counter, &str) -> Result<(), String>,
    ) -> Result<(), String> {
        let catalog = self.catalog(id)?;
        // A tab activation can rotate the view lease. The insertion still
        // targets the original PTY and prompt, while LocalSessions::input
        // independently validates the current writable attachment.
        if catalog.owner.session != owner.session || catalog.owner.epoch != owner.epoch {
            return Err("This workflow was selected for a different terminal session.".into());
        }
        let workflow = catalog.find(name)?;
        let command = render(workflow, values)?;
        enqueue(catalog.prompt, &command)?;
        self.catalog = None;
        Ok(())
    }
}

impl Catalog {
    fn find(&self, name: &str) -> Result<&Workflow, String> {
        self.picker
            .entries()
            .iter()
            .find(|workflow| workflow.name == name)
            .ok_or_else(|| "The selected workflow is unavailable.".into())
    }

    fn results(&self) -> LibraryView {
        let config = config_directory();
        LibraryView::Results {
            catalog_id: self.id,
            empty: self.picker.is_empty(),
            total: self.picker.entries().len(),
            config_dir: config
                .as_ref()
                .map(|dir| safe_inline_display(&dir.to_string_lossy(), MAX_LOGGED_PATH_BYTES)),
            rows: self
                .picker
                .filtered()
                .into_iter()
                .map(|workflow| WorkflowRow {
                    name: workflow.name.clone(),
                    description: workflow.description.clone(),
                    source: workflow
                        .source_path
                        .as_deref()
                        .and_then(|path| source_label(path, config.as_deref())),
                    tags: workflow
                        .tags
                        .iter()
                        .take(4)
                        .map(|tag| safe_inline_display(tag, 48))
                        .collect(),
                })
                .collect(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jterm_core::workflows::{workflow_files_in, WorkflowArg};
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn development_examples_are_bound_to_this_build_not_the_working_directory() {
        let exe = std::env::current_exe().unwrap();
        let spec = search_spec(Some(&exe));
        assert_eq!(spec.app(), "aether");
        assert_eq!(spec.env_var(), "AETHER_WORKFLOW_DIR");
        assert_eq!(spec.dev_root(), Some(source_library().as_path()));
        let direct = cargo_profile(Path::new(env!("OUT_DIR")))
            .unwrap()
            .join("tauri-terminal-lab");
        assert_eq!(search_spec(Some(&direct)), spec);
        // Exercise the actual physical path even if Cargo's configured
        // target directory contains a symlink.
        let physical = Path::new(env!("OUT_DIR")).canonicalize().unwrap();
        assert_eq!(physical, Path::new(env!("AETHER_WORKFLOW_BUILD_OUT")));
        let profile = cargo_profile(&physical).unwrap();
        assert_eq!(search_spec(Some(&profile.join("deps/test"))), spec);
        for suffix in ["other/test", "build/foreign/abc/out/test"] {
            assert!(search_spec(Some(&profile.join(suffix)))
                .dev_root()
                .is_none());
        }
        for path in [
            "/usr/bin/aether",
            "/other/target/release/tauri-terminal-lab",
            "target/debug/tauri-terminal-lab",
        ] {
            assert!(search_spec(Some(Path::new(path))).dev_root().is_none());
        }
        assert!(search_spec(None).dev_root().is_none());
    }

    #[test]
    fn cargo_layouts_recognize_the_profile_and_only_our_package_outputs() {
        let profile = Path::new("/custom/build/target/release");
        for suffix in [
            "build/tauri-terminal-lab-abc/out",
            "build/tauri-terminal-lab/abc/out",
        ] {
            assert_eq!(cargo_profile(&profile.join(suffix)), Some(profile));
        }
        assert!(built_here(profile, profile));
        assert!(built_here(&profile.join("deps"), profile));
        assert!(built_here(
            &profile.join("build/tauri-terminal-lab/def/out"),
            profile
        ));
        assert!(!built_here(&profile.join("build/other/def/out"), profile));
        assert!(!built_here(&profile.join("arbitrary/out"), profile));
    }

    #[test]
    fn all_shared_examples_load_and_obey_required_argument_rules() {
        let root = source_library();
        let candidates = workflow_files_in(&root);
        let mut picker = load_picker(&[root]);
        assert_eq!(candidates.len(), 6);
        assert_eq!(picker.entries().len(), candidates.len());
        for workflow in picker.entries() {
            assert!(candidates.contains(workflow.source_path.as_ref().unwrap()));
            let result = render(workflow, &HashMap::new());
            if workflow.name == "Docker: tail container logs" {
                assert_eq!(result.unwrap_err(), "missing values: container");
                let values = HashMap::from([("container".into(), "example".into())]);
                assert_eq!(
                    render(workflow, &values).unwrap(),
                    "docker logs -f --tail 100 example"
                );
            } else {
                assert!(!result.unwrap().is_empty());
            }
        }
        picker.set_query("missing-workflow");
        assert!(picker.filtered().is_empty());
        picker.set_query("native-report-fixture");
        assert!(picker.filtered().is_empty());
    }

    #[test]
    fn configured_library_wins_and_reopening_discovers_changes_without_writing_files() {
        let base = tempfile::tempdir().unwrap();
        let user = base.path().join("user");
        let extra = base.path().join("extra");
        let absent = base.path().join("absent");
        fs::create_dir(&user).unwrap();
        fs::create_dir(&extra).unwrap();
        let custom = user.join("z-local.toml");
        fs::write(&custom, "name='Find large files'\ncommand='printf {value}'\n[[args]]\nname='value'\ndefault=''\n").unwrap();
        fs::write(
            extra.join("a.yaml"),
            "name: Find large files\ncommand: echo extra\n",
        )
        .unwrap();
        fs::write(
            extra.join("b.yaml"),
            "name: YAML check\ncommand: echo yaml\n",
        )
        .unwrap();
        fs::write(
            user.join("padded.toml"),
            "name='Broken'\ncommand='echo'\n[[args]]\nname=' bad '\n",
        )
        .unwrap();
        symlink(
            source_library().join("git-feature.yaml"),
            user.join("link.yaml"),
        )
        .unwrap();
        let paths = [user.clone(), extra, absent.clone(), source_library()];
        let first = load_picker(&paths);
        assert_eq!(first.entries().len(), 7);
        assert_eq!(first.entries()[0].source_path.as_ref(), Some(&custom));
        assert_eq!(
            render(&first.entries()[0], &HashMap::new()).unwrap(),
            "printf "
        );
        assert_eq!(first.entries()[1].name, "YAML check");
        assert_eq!(
            source_label(&custom, Some(&user)).as_deref(),
            Some("User config · z-local.toml")
        );
        assert!(!absent.exists());
        fs::remove_file(custom).unwrap();
        let refreshed = load_picker(&paths);
        assert_eq!(refreshed.entries()[0].command, "echo extra");
        assert_eq!(first.entries()[0].command, "printf {value}");
    }

    #[test]
    fn a_workflow_is_admitted_once_for_its_original_view_and_prompt() {
        let owner = Attachment {
            session: "fixture".into(),
            epoch: 1,
            generation: 2,
        };
        let prompt = Counter::new(7).unwrap();
        let id = Uuid::new_v4();
        let entry = Workflow {
            name: "Report".into(),
            description: String::new(),
            command: "printf '%s' '{value}'".into(),
            tags: Vec::new(),
            shell: None,
            args: vec![WorkflowArg {
                name: "value".into(),
                description: String::new(),
                default: None,
            }],
            source_path: None,
        };
        let mut workflows = LocalWorkflows {
            catalog: Some(Catalog {
                id,
                owner: owner.clone(),
                prompt,
                picker: WorkflowPicker::new(vec![entry], PICKER_POLICY),
            }),
        };
        let refused = |_, _: &str| panic!("invalid request reached the PTY");
        let values = HashMap::from([("value".into(), "世界".into())]);
        let reattached = Attachment {
            generation: 3,
            ..owner.clone()
        };
        let foreign = Attachment {
            epoch: 2,
            ..reattached.clone()
        };
        assert!(workflows
            .insert(id, &foreign, "Report", &values, refused)
            .is_err());
        assert!(workflows
            .insert(id, &owner, "Report", &HashMap::new(), refused)
            .is_err());
        assert!(workflows
            .insert(id, &owner, "Report", &values, |_, _| Err(
                "The prompt changed.".into()
            ))
            .is_err());
        workflows
            .insert(
                id,
                &reattached,
                "Report",
                &values,
                |bound_prompt, command| {
                    assert_eq!(bound_prompt, prompt);
                    assert_eq!(command, "printf '%s' '世界'");
                    Ok(())
                },
            )
            .unwrap();
        assert!(workflows
            .insert(id, &owner, "Report", &values, refused)
            .is_err());
    }
}
