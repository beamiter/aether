//! In-memory, single-window authority for a document replacement. Never persisted.
use super::{valid_identity, Attachment};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    time::{Duration, Instant},
};

const LIFETIME: Duration = Duration::from_secs(30);
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct View {
    version: u8,
    tabs: Vec<Tab>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    split_enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    split_epochs: Option<Vec<u32>>,
    detached_local: Option<Attachment>,
    remote_draft: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    views: Option<Vec<GroupView>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    remotes: Option<Vec<Remote>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    groups: Option<Vec<Group>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    active_group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tree: Option<PaneTree>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(untagged)]
enum PaneTree {
    Leaf(PaneLeaf),
    Split(Box<PaneSplit>),
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct PaneLeaf {
    epoch: u32,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct PaneSplit {
    arrangement: String,
    share: u16,
    first: PaneTree,
    second: PaneTree,
}
impl PaneTree {
    fn validate(&self, epochs: &HashSet<u32>) -> bool {
        fn visit(
            tree: &PaneTree,
            epochs: &HashSet<u32>,
            seen: &mut HashSet<u32>,
            budget: &mut usize,
        ) -> bool {
            if *budget == 0 {
                return false;
            }
            *budget -= 1;
            match tree {
                PaneTree::Leaf(leaf) => epochs.contains(&leaf.epoch) && seen.insert(leaf.epoch),
                PaneTree::Split(split) => {
                    matches!(split.arrangement.as_str(), "rows" | "columns")
                        && (100..=900).contains(&split.share)
                        && visit(&split.first, epochs, seen, budget)
                        && visit(&split.second, epochs, seen, budget)
                }
            }
        }
        let mut seen = HashSet::new();
        visit(self, epochs, &mut seen, &mut 15) && seen.len() >= 2
    }
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Tab {
    owner: Attachment,
    shell: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    remote_kind: Option<String>,
    pane_id: Option<String>,
    geometry: Option<Geometry>,
    draft: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pinned: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    marked: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    presentation: Option<String>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Geometry {
    rows: u16,
    cols: u16,
}
impl View {
    pub(super) fn validate(&self) -> Result<(), String> {
        let valid_owner =
            |v: &Attachment| valid_identity(&v.session) && v.epoch > 0 && v.generation > 0;
        let draft = |v: &str| v.len() <= 16384 && !v.contains('\0');
        let mut epochs = HashSet::new();
        let mut sessions = HashSet::new();
        let mut panes = HashSet::new();
        let valid = matches!(self.version, 1 | 2)
            && self.tabs.len() <= 8
            && draft(&self.remote_draft)
            && self.tabs.iter().all(|tab| {
                (self.version == 2 || tab.cwd.is_none() && tab.presentation.is_none())
                    && tab.cwd.as_ref().is_none_or(|cwd| {
                        cwd.starts_with('/') && cwd.len() <= 4096 && !cwd.contains('\0')
                    })
                    && tab
                        .presentation
                        .as_deref()
                        .is_none_or(|mode| matches!(mode, "terminal" | "block" | "chat"))
                    && valid_owner(&tab.owner)
                    && epochs.insert(tab.owner.epoch)
                    && sessions.insert(tab.owner.session.as_str())
                    && matches!(tab.shell.as_str(), "plain" | "jsh")
                    && tab.remote_kind.as_deref().is_none_or(|kind| {
                        matches!(kind, "ssh" | "docker" | "remote")
                            && tab.shell == "plain"
                            && tab.cwd.is_none()
                    })
                    && draft(&tab.draft)
                    && tab.title.as_ref().is_none_or(|title| {
                        title.chars().count() <= 80 && !title.chars().any(char::is_control)
                    })
                    && tab.pane_id.as_ref().is_none_or(|id| {
                        tab.shell == "jsh"
                            && id.len() == 32
                            && id
                                .bytes()
                                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
                            && panes.insert(id)
                    })
                    && tab
                        .geometry
                        .as_ref()
                        .is_none_or(|g| (1..=128).contains(&g.rows) && (1..=256).contains(&g.cols))
            })
            && (if self.version == 1 {
                self.views.is_none()
                    && self.remotes.is_none()
                    && self.groups.is_none()
                    && self.active_group.is_none()
                    && self.tree.as_ref().is_none_or(|tree| tree.validate(&epochs))
                    && self.split_enabled.is_some()
                    && self.split_epochs.as_ref().is_some_and(|split| {
                        split.len()
                            == if self.split_enabled == Some(true) {
                                2
                            } else {
                                0
                            }
                            && split.iter().all(|epoch| epochs.contains(epoch))
                            && (split.len() != 2 || split[0] != split[1])
                    })
            } else {
                self.split_enabled.is_none()
                    && self.split_epochs.is_none()
                    && self.tree.is_none()
                    && self.validate_groups()
            })
            && self
                .detached_local
                .as_ref()
                .is_none_or(|v| valid_owner(v) && self.tabs.iter().any(|tab| tab.owner == *v));
        if valid
            && (self.version != 2
                || serde_json::to_vec(self).is_ok_and(|bytes| bytes.len() <= 384 * 1024))
        {
            Ok(())
        } else {
            Err("Invalid retained terminal layout.".into())
        }
    }
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Remote {
    pub(super) view_id: String,
    pub(super) owner: Attachment,
    draft: String,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum GroupView {
    Local {
        id: String,
        #[serde(rename = "localIndex")]
        local_index: usize,
    },
    Ssh {
        id: String,
        #[serde(rename = "viewId")]
        view_id: String,
    },
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Group {
    id: String,
    active: String,
    tree: GroupTree,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    metadata: Option<GroupMetadata>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct GroupMetadata {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pinned: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    marked: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    private_title: Option<bool>,
}
impl GroupMetadata {
    fn valid(&self) -> bool {
        static CONTROLS: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        self.title.as_ref().is_none_or(|title| {
            title.encode_utf16().count() <= 80
                && !CONTROLS
                    .get_or_init(|| {
                        regex::Regex::new(r"[\p{Cc}\p{Cf}]")
                            .expect("constant Unicode category expression")
                    })
                    .is_match(title)
        })
    }
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(untagged)]
enum GroupTree {
    Leaf(GroupLeaf),
    Split(Box<GroupSplit>),
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct GroupLeaf {
    view_id: String,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct GroupSplit {
    arrangement: String,
    share: u16,
    first: GroupTree,
    second: GroupTree,
}
pub(super) fn valid_view_id(id: &str) -> bool {
    valid_identity(id)
        || (id.len() == 36 && uuid::Uuid::parse_str(id).is_ok_and(|value| value.to_string() == id))
}
impl View {
    pub(super) fn grouped(&self) -> bool {
        self.version == 2
    }
    pub(super) fn local_owners(&self) -> Vec<Attachment> {
        self.tabs.iter().map(|tab| tab.owner.clone()).collect()
    }
    pub(super) fn remotes(&self) -> &[Remote] {
        self.remotes.as_deref().unwrap_or_default()
    }
    pub(super) fn active_remote(&self) -> Option<&Remote> {
        let group = self
            .groups
            .as_ref()?
            .iter()
            .find(|group| Some(&group.id) == self.active_group.as_ref())?;
        let view_id = self.views.as_ref()?.iter().find_map(|view| match view {
            GroupView::Ssh { id, view_id } if id == &group.active => Some(view_id),
            _ => None,
        })?;
        self.remotes()
            .iter()
            .find(|remote| &remote.view_id == view_id)
    }
    fn validate_groups(&self) -> bool {
        let (Some(views), Some(remotes), Some(groups), Some(active)) =
            (&self.views, &self.remotes, &self.groups, &self.active_group)
        else {
            return false;
        };
        if views.is_empty()
            || views.len() > 16
            || remotes.is_empty()
            || remotes.len() > 8
            || groups.is_empty()
            || groups.len() > 16
        {
            return false;
        }
        let mut remote_ids = HashSet::new();
        if !remotes.iter().all(|remote| {
            valid_view_id(&remote.view_id)
                && remote_ids.insert(remote.view_id.as_str())
                && valid_identity(&remote.owner.session)
                && remote.owner.epoch > 0
                && remote.owner.generation > 0
                && remote.draft.len() <= 16384
                && !remote.draft.contains('\0')
        }) {
            return false;
        }
        let mut ids = HashSet::new();
        let mut local = HashSet::new();
        let mut ssh = HashSet::new();
        let mut locals = HashSet::new();
        for view in views {
            let valid = match view {
                GroupView::Local { id, local_index } => {
                    locals.insert(id.as_str());
                    valid_identity(id)
                        && ids.insert(id.as_str())
                        && *local_index < self.tabs.len()
                        && local.insert(*local_index)
                }
                GroupView::Ssh { id, view_id } => {
                    valid_identity(id)
                        && ids.insert(id.as_str())
                        && remote_ids.contains(view_id.as_str())
                        && ssh.insert(view_id.as_str())
                }
            };
            if !valid {
                return false;
            }
        }
        if local.len() != self.tabs.len() || ssh.len() != remotes.len() {
            return false;
        }
        fn visit<'a>(
            tree: &'a GroupTree,
            ids: &HashSet<&str>,
            all: &mut HashSet<&'a str>,
            members: &mut HashSet<&'a str>,
            budget: &mut usize,
        ) -> bool {
            if *budget == 0 {
                return false;
            }
            *budget -= 1;
            match tree {
                GroupTree::Leaf(leaf) => {
                    ids.contains(leaf.view_id.as_str())
                        && all.insert(&leaf.view_id)
                        && members.insert(&leaf.view_id)
                        && members.len() <= 8
                }
                GroupTree::Split(split) => {
                    matches!(split.arrangement.as_str(), "rows" | "columns")
                        && (100..=900).contains(&split.share)
                        && visit(&split.first, ids, all, members, budget)
                        && visit(&split.second, ids, all, members, budget)
                }
            }
        }
        let mut all = HashSet::new();
        let mut group_ids = HashSet::new();
        for group in groups {
            let mut members = HashSet::new();
            if group
                .metadata
                .as_ref()
                .is_some_and(|metadata| !metadata.valid())
            {
                return false;
            }
            if !valid_identity(&group.id)
                || !group_ids.insert(group.id.as_str())
                || !visit(&group.tree, &ids, &mut all, &mut members, &mut 15)
                || !members.contains(group.active.as_str())
            {
                return false;
            }
            let valid_mode = match group.mode.as_deref() {
                None => true,
                Some("nested") => true,
                Some("pair") => members.len() == 2 && members.iter().all(|id| locals.contains(id)),
                Some("triple") => {
                    members.len() == 3
                        && members.iter().all(|id| locals.contains(id))
                        && matches!(&group.tree,GroupTree::Split(root) if root.arrangement=="columns"&&matches!(root.first,GroupTree::Leaf(_))&&matches!(&root.second,GroupTree::Split(right) if right.arrangement=="rows"&&matches!(right.first,GroupTree::Leaf(_))&&matches!(right.second,GroupTree::Leaf(_))))
                }
                _ => false,
            };
            if !valid_mode {
                return false;
            }
        }
        all.len() == ids.len()
            && group_ids.contains(active.as_str())
            && self.active_remote().is_some()
    }
}
pub(super) struct Pending {
    pub(super) ticket: String,
    pub(super) owner: Attachment,
    pub(super) view: View,
    window: String,
    expires: Instant,
}
impl Pending {
    pub(super) fn new(owner: Attachment, view: View, window: &str, now: Instant) -> Self {
        Self {
            ticket: uuid::Uuid::new_v4().simple().to_string(),
            owner,
            view,
            window: window.into(),
            expires: now + LIFETIME,
        }
    }
    pub(super) fn expired(&self, now: Instant) -> bool {
        now >= self.expires
    }
    pub(super) fn authorize(
        &self,
        ticket: &str,
        window: &str,
        owner: &Attachment,
        read_only: bool,
        uncertain: bool,
        now: Instant,
    ) -> Result<(), String> {
        if self.expired(now)
            || ticket != self.ticket
            || window != self.window
            || owner != &self.owner
            || read_only
            || uncertain
        {
            Err("The one-use SSH writer handoff is unavailable. Reconnect view-only.".into())
        } else {
            Ok(())
        }
    }
}
// Reader metadata is not a writer capability. Keep one bounded snapshot for a
// short recovery window, tied to the original native window and SSH actor.
pub(super) struct RetainedLayout {
    owner: Attachment,
    window: String,
    view: View,
    expires: Instant,
}
impl Pending {
    pub(super) fn belongs_to(&self, window: &str) -> bool {
        self.window == window
    }
    pub(super) fn retained_layout(&self) -> RetainedLayout {
        let mut view = self.view.clone();
        // Never restore an unsent remote command into an unrelated local input.
        view.remote_draft.clear();
        if let Some(remotes) = view.remotes.as_mut() {
            for remote in remotes {
                remote.draft.clear();
            }
        }
        RetainedLayout {
            owner: self.owner.clone(),
            window: self.window.clone(),
            view,
            expires: self.expires + Duration::from_secs(270),
        }
    }
}
impl RetainedLayout {
    pub(super) fn matches(&self, window: &str, current: &Attachment) -> bool {
        self.window == window
            && self.owner.session == current.session
            && self.owner.epoch == current.epoch
            && current.generation >= self.owner.generation
    }
    pub(super) fn take(
        self,
        window: &str,
        current: &Attachment,
        now: Instant,
    ) -> Result<View, String> {
        if !self.matches(window, current) || now >= self.expires {
            return Err(
                "Retained local layout is unavailable for this window and SSH actor.".into(),
            );
        }
        Ok(self.view)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn owner() -> Attachment {
        Attachment {
            session: "a".repeat(32),
            epoch: 7,
            generation: 3,
        }
    }
    fn view() -> View {
        serde_json::from_value(serde_json::json!({"version":1,"tabs":[],"splitEnabled":false,"splitEpochs":[],"detachedLocal":null,"remoteDraft":""})).unwrap()
    }
    #[test]
    fn nested_reload_tree_rejects_foreign_duplicate_and_out_of_range_splits() {
        let tree: PaneTree = serde_json::from_value(serde_json::json!({
            "arrangement":"rows","share":500,"first":{"epoch":1},"second":{"epoch":2}
        }))
        .unwrap();
        assert!(tree.validate(&HashSet::from([1, 2])));
        assert!(!tree.validate(&HashSet::from([1])));
        for bad in [
            serde_json::json!({"arrangement":"rows","share":500,"first":{"epoch":1},"second":{"epoch":1}}),
            serde_json::json!({"arrangement":"rows","share":950,"first":{"epoch":1},"second":{"epoch":2}}),
        ] {
            let tree: PaneTree = serde_json::from_value(bad).unwrap();
            assert!(!tree.validate(&HashSet::from([1, 2])));
        }
    }

    #[test]
    fn tab_metadata_round_trips_and_rejects_unbounded_names() {
        let mut value = serde_json::json!({"version":1,"tabs":[{
            "owner":owner(),"shell":"plain","paneId":null,"geometry":null,"draft":"",
            "title":"Build 中文","pinned":true,"marked":true
        }],"splitEnabled":false,"splitEpochs":[],"detachedLocal":null,"remoteDraft":""});
        let view: View = serde_json::from_value(value.clone()).unwrap();
        assert!(view.validate().is_ok());
        assert_eq!(serde_json::to_value(view).unwrap(), value);
        value["tabs"][0]["remoteKind"] = serde_json::json!("docker");
        let remote: View = serde_json::from_value(value.clone()).unwrap();
        assert!(remote.validate().is_ok());
        assert_eq!(serde_json::to_value(remote).unwrap(), value);
        value["tabs"][0]["remoteKind"] = serde_json::json!("local");
        assert!(serde_json::from_value::<View>(value.clone())
            .unwrap()
            .validate()
            .is_err());
        value["tabs"][0]
            .as_object_mut()
            .unwrap()
            .remove("remoteKind");
        value["tabs"][0]["title"] = serde_json::json!("x".repeat(81));
        assert!(serde_json::from_value::<View>(value)
            .unwrap()
            .validate()
            .is_err());
    }

    #[test]
    fn ssh_reload_authority_is_one_use_same_window_exact_generation_and_bounded() {
        let now = Instant::now();
        let mut slot = Some(Pending::new(owner(), view(), "main", now));
        let p = slot.take().unwrap();
        assert!(slot.take().is_none());
        assert!(p
            .authorize(&p.ticket, "main", &owner(), false, false, now)
            .is_ok());
        for (ticket, window, read_only, uncertain) in [
            ("wrong", "main", false, false),
            (&p.ticket, "other", false, false),
            (&p.ticket, "main", true, false),
            (&p.ticket, "main", false, true),
        ] {
            assert!(p
                .authorize(ticket, window, &owner(), read_only, uncertain, now)
                .is_err());
        }
        let mut stale = owner();
        stale.generation += 1;
        assert!(p
            .authorize(&p.ticket, "main", &stale, false, false, now)
            .is_err());
        assert!(p
            .authorize(&p.ticket, "main", &owner(), false, false, now + LIFETIME)
            .is_err());
    }
    #[test]
    fn ssh_reload_layout_rejects_duplicates_geometry_and_excess_drafts() {
        assert!(view().validate().is_ok());
        let mut v = view();
        v.remote_draft = "x".repeat(16385);
        assert!(v.validate().is_err());
        let row = serde_json::json!({"owner":owner(),"shell":"plain","paneId":null,"geometry":{"rows":24,"cols":80},"draft":"kept"});
        let mut v:View=serde_json::from_value(serde_json::json!({"version":1,"tabs":[row.clone(),row],"splitEnabled":false,"splitEpochs":[],"detachedLocal":null,"remoteDraft":""})).unwrap();
        assert!(v.validate().is_err());
        v.tabs.pop();
        assert!(v.validate().is_ok());
        v.tabs[0].geometry.as_mut().unwrap().cols = 257;
        assert!(v.validate().is_err());
    }
}

#[cfg(test)]
mod retained_tests {
    use super::*;
    #[test]
    fn ssh_reload_reader_metadata_has_no_writer_grant_and_expires_without_refresh() {
        let now = Instant::now();
        let owner = Attachment {
            session: "a".repeat(32),
            epoch: 3,
            generation: 5,
        };
        let view:View=serde_json::from_value(serde_json::json!({"version":1,"tabs":[],"splitEnabled":false,"splitEpochs":[],"detachedLocal":null,"remoteDraft":"must not insert"})).unwrap();
        let pending = Pending::new(owner.clone(), view, "main", now);
        assert!(pending
            .retained_layout()
            .take("main", &owner, now)
            .unwrap()
            .remote_draft
            .is_empty());
        assert!(pending
            .retained_layout()
            .take("other", &owner, now)
            .is_err());
        let mut foreign = owner.clone();
        foreign.session = "b".repeat(32);
        assert!(pending
            .retained_layout()
            .take("main", &foreign, now)
            .is_err());
        foreign = owner.clone();
        foreign.generation -= 1;
        assert!(pending
            .retained_layout()
            .take("main", &foreign, now)
            .is_err());
        assert!(pending
            .retained_layout()
            .take("main", &owner, now + Duration::from_secs(300))
            .is_err());
    }
}

#[cfg(test)]
mod grouped_tests {
    use super::*;
    fn value() -> serde_json::Value {
        serde_json::json!({"version":2,"tabs":[{"owner":{"session":"1".repeat(32),"epoch":1,"generation":2},"shell":"plain","paneId":null,"geometry":{"rows":24,"cols":80},"draft":"local","cwd":"/tmp/文","presentation":"terminal"}],
            "views":[{"id":"a".repeat(32),"kind":"local","localIndex":0},{"id":"b".repeat(32),"kind":"ssh","viewId":"c".repeat(32)}],
            "remotes":[{"viewId":"c".repeat(32),"owner":{"session":"2".repeat(32),"epoch":1,"generation":3},"draft":"remote"}],
            "groups":[{"id":"d".repeat(32),"active":"b".repeat(32),"tree":{"arrangement":"columns","share":333,"first":{"viewId":"a".repeat(32)},"second":{"viewId":"b".repeat(32)}},"mode":"nested"}],
            "activeGroup":"d".repeat(32),"detachedLocal":null,"remoteDraft":"remote"})
    }
    fn check(value: serde_json::Value) -> Result<(), String> {
        serde_json::from_value::<View>(value)
            .map_err(|error| error.to_string())?
            .validate()
    }
    #[test]
    fn grouped_reload_is_bounded_partitioned_and_fenced_to_a_logical_active_ssh_view() {
        let source = value();
        check(source.clone()).unwrap();
        for kind in 0..7 {
            let mut invalid = source.clone();
            match kind {
                0 => invalid["groups"][0]["active"] = "a".repeat(32).into(),
                1 => invalid["groups"][0]["tree"]["second"]["viewId"] = "a".repeat(32).into(),
                2 => invalid["views"][0]["localIndex"] = 1.into(),
                3 => invalid["groups"][0]["mode"] = "pair".into(),
                4 => invalid["tabs"][0]["cwd"] = "relative".into(),
                5 => invalid["tabs"][0]["presentation"] = "foreign".into(),
                6 => invalid["remotes"][0]["draft"] = "x".repeat(16385).into(),
                _ => unreachable!(),
            }
            assert!(
                check(invalid).is_err(),
                "accepted invalid grouped reload {kind}"
            );
        }
        let encoded =
            serde_json::to_value(serde_json::from_value::<View>(source).unwrap()).unwrap();
        assert!(encoded.get("splitEnabled").is_none());
        assert!(encoded.get("splitEpochs").is_none());
    }
}

#[cfg(test)]
mod metadata_tests {
    use super::*;
    #[test]
    fn group_metadata_has_exact_unicode_bounds_and_preserves_empty_clear_sentinel() {
        let metadata = |value: serde_json::Value| serde_json::from_value::<GroupMetadata>(value);
        for value in [
            serde_json::json!({}),
            serde_json::json!({"title":"❤️ 文","pinned":true,"marked":false}),
            serde_json::json!({"title":"😀".repeat(40)}),
        ] {
            assert!(metadata(value).unwrap().valid());
        }
        for title in [
            "x\n".into(),
            "x\u{202e}".into(),
            "x\u{200d}".into(),
            "😀".repeat(41),
        ] {
            assert!(!metadata(serde_json::json!({"title":title}))
                .unwrap()
                .valid());
        }
        assert!(metadata(serde_json::json!({"unknown":true})).is_err());
        assert!(metadata(serde_json::json!({"pinned":"yes"})).is_err());
        assert!(metadata(serde_json::json!({"privateTitle":"yes"})).is_err());
        let private = metadata(serde_json::json!({"privateTitle":true})).unwrap();
        assert_eq!(
            serde_json::to_value(private).unwrap(),
            serde_json::json!({"privateTitle":true})
        );
        let group:Group=serde_json::from_value(serde_json::json!({"id":"a".repeat(32),"active":"b".repeat(32),"tree":{"viewId":"b".repeat(32)},"metadata":{}})).unwrap();
        assert_eq!(
            serde_json::to_value(group).unwrap()["metadata"],
            serde_json::json!({})
        );
    }
}
