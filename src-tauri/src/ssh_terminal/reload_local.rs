//! Local eligibility is sealed by the native SSH ticket, never carried as a
//! writer grant in renderer metadata. Locks are released before SSH IO.
use super::*;
use crate::local_sessions::LocalSessions;
#[derive(Debug, PartialEq)]
enum Handoff {
    Prepare(Option<Vec<Attachment>>),
    Claim(String),
    Recover,
    None,
}
fn handoff(action: &Action) -> Handoff {
    match action {
        Action::PrepareReload { view, .. }
        | Action::View {
            action: ViewAction::PrepareReload { view, .. },
            ..
        } => Handoff::Prepare(
            (view.grouped() && view.validate().is_ok()).then(|| view.local_owners()),
        ),
        Action::ClaimReload { ticket }
        | Action::View {
            action: ViewAction::ClaimReload { ticket },
            ..
        } => Handoff::Claim(ticket.clone()),
        Action::RecoverReloadLayout
        | Action::View {
            action: ViewAction::RecoverReloadLayout,
            ..
        } => Handoff::Recover,
        _ => Handoff::None,
    }
}
#[derive(Default, Deserialize)]
struct Header {
    ticket: Option<String>,
    input_allowed: Option<bool>,
    view: Option<GroupVersion>,
}
#[derive(Deserialize)]
struct GroupVersion {
    version: u8,
}
fn header(reply: &Response) -> Header {
    // Deserialize only the bounded metadata header. Unknown fields, including
    // packed raw frames, are skipped without constructing a JSON value tree.
    match reply {
        Response::Viewed {
            response: Some(inner),
            ..
        } => header(inner),
        Response::Annotated(raw) => serde_json::from_str(raw.get()).unwrap_or_default(),
        Response::Json(value) | Response::Snapshot(SnapshotReply::Compatibility(value)) => Header {
            ticket: value
                .get("ticket")
                .and_then(Value::as_str)
                .map(str::to_owned),
            input_allowed: value.get("input_allowed").and_then(Value::as_bool),
            view: value
                .get("view")
                .and_then(|view| view.get("version"))
                .and_then(Value::as_u64)
                .and_then(|version| u8::try_from(version).ok())
                .map(|version| GroupVersion { version }),
        },
        Response::Snapshot(SnapshotReply::Packed { receipt, view, .. }) => Header {
            ticket: None,
            input_allowed: receipt.input_allowed,
            view: view
                .as_ref()
                .and_then(|view| view.get("version"))
                .and_then(Value::as_u64)
                .and_then(|version| u8::try_from(version).ok())
                .map(|version| GroupVersion { version }),
        },
        _ => Header::default(),
    }
}
pub(super) async fn dispatch(
    terminal: Arc<Mutex<SshTerminal>>,
    locals: Arc<Mutex<LocalSessions>>,
    action: Action,
    store: Option<Store>,
    label: String,
) -> Result<Response, String> {
    let handoff = handoff(&action);
    if matches!(handoff, Handoff::Recover) {
        super::super::run_bridge(locals.clone(), |locals| {
            locals.discard_group_reload_writers();
            Ok(())
        })
        .await?;
    }
    let response = registry::dispatch(terminal, action, store, label).await;
    match handoff {
        Handoff::Prepare(Some(owners)) => {
            if let Ok(reply) = &response {
                if let Some(ticket) = header(reply).ticket.filter(|ticket| valid_identity(ticket)) {
                    super::super::run_bridge(locals, move |locals| {
                        locals.seal_group_reload_writers(&ticket, &owners);
                        Ok(())
                    })
                    .await?;
                }
            }
        }
        Handoff::Claim(ticket) => {
            let confirmed = response.as_ref().is_ok_and(|reply| {
                let header = header(reply);
                header.input_allowed == Some(true)
                    && header.view.is_some_and(|view| view.version == 2)
            });
            super::super::run_bridge(locals, move |locals| {
                locals.finish_group_reload_writers(&ticket, confirmed);
                Ok(())
            })
            .await?;
        }
        _ => {}
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    fn grouped() -> Box<reload::View> {
        serde_json::from_value(json!({"version":2,"tabs":[{"owner":{"session":"1".repeat(32),"epoch":1,"generation":2},"shell":"plain","paneId":null,"geometry":null,"draft":"local"}],"views":[{"id":"a".repeat(32),"kind":"local","localIndex":0},{"id":"b".repeat(32),"kind":"ssh","viewId":"c".repeat(32)}],"remotes":[{"viewId":"c".repeat(32),"owner":{"session":"2".repeat(32),"epoch":1,"generation":3},"draft":"remote"}],"groups":[{"id":"d".repeat(32),"active":"b".repeat(32),"tree":{"arrangement":"columns","share":500,"first":{"viewId":"a".repeat(32)},"second":{"viewId":"b".repeat(32)}}}],"activeGroup":"d".repeat(32),"detachedLocal":null,"remoteDraft":"remote"})).unwrap()
    }
    #[test]
    fn grouped_prepare_extracts_exact_local_owners_for_both_router_shapes() {
        let owner = Attachment {
            session: "2".repeat(32),
            epoch: 1,
            generation: 3,
        };
        for action in [
            Action::PrepareReload {
                owner: owner.clone(),
                view: grouped(),
            },
            Action::View {
                view_id: "c".repeat(32),
                action: ViewAction::PrepareReload {
                    owner,
                    view: grouped(),
                },
            },
        ] {
            let Handoff::Prepare(Some(owners)) = handoff(&action) else {
                panic!("grouped handoff required")
            };
            assert_eq!(
                owners,
                vec![Attachment {
                    session: "1".repeat(32),
                    epoch: 1,
                    generation: 2
                }]
            );
        }
    }
    #[test]
    fn wrapped_and_raw_native_headers_preserve_ticket_and_require_explicit_grouped_writer_grant() {
        let ticket = "f".repeat(32);
        let prepared = Response::Annotated(
            RawValue::from_string(json!({"ticket":ticket,"view_id":"c".repeat(32)}).to_string())
                .unwrap(),
        );
        assert_eq!(header(&prepared).ticket, Some(ticket.clone()));
        let claim=Response::Viewed {view_id:"c".repeat(32),active:true,catalog_id:None,destination:None,response:Some(Box::new(Response::Annotated(RawValue::from_string(r#"{"view_id":"cccccccccccccccccccccccccccccccc","input_allowed":true,"view":{"version":2},"frame":{"ignored":{"huge":"metadata must not parse into Value"}}}"#.into()).unwrap()))),error:None};
        let extracted = header(&claim);
        assert_eq!(extracted.input_allowed, Some(true));
        assert_eq!(extracted.view.unwrap().version, 2);
        for action in [
            Action::ClaimReload {
                ticket: ticket.clone(),
            },
            Action::View {
                view_id: "c".repeat(32),
                action: ViewAction::ClaimReload {
                    ticket: ticket.clone(),
                },
            },
        ] {
            assert_eq!(handoff(&action), Handoff::Claim(ticket.clone()));
        }
        assert_eq!(handoff(&Action::RecoverReloadLayout), Handoff::Recover);
    }
}
