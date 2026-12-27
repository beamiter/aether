//! Read-only SSH history requests reuse the bound actor and exact attachment.
use super::*;
use tauri_terminal_frame_bridge::history_search::HistorySearchResponse;
use tauri_terminal_frame_bridge::terminal_transport::history::CopyReceipt;
impl RemoteSession {
    pub(super) fn history_request(&mut self, command: Command) -> Result<Response, String> {
        self.ensure_relay()?;
        let relay = self.relay.as_mut().unwrap();
        if !relay.supports_projected_history() {
            return Err(
                "Update the SSH terminal owner and helper to use projected history and find."
                    .into(),
            );
        }
        let result = match command {
            Command::HistoryProjected {
                owner,
                offset,
                frame_version,
                compact_offsets,
                anchor,
                shift,
            } => relay
                .history_projected(owner, offset, frame_version, compact_offsets, anchor, shift)
                .map(|result| result.map(Response::HistoryProjection)),
            Command::SearchHistory {
                owner,
                search,
                frame_version,
                compact_offsets,
            } => relay
                .search_history(owner, search, frame_version, compact_offsets)
                .map(|result| result.map(Response::HistorySearch)),
            Command::HistoryCopy { owner, selection } => relay
                .history_copy(owner, selection)
                .map(|result| result.map(Response::HistoryCopy)),
            _ => return Err("Invalid SSH history operation.".into()),
        };
        match result {
            Ok(result) => {
                let response = result?;
                match &response {
                    Response::HistoryProjection(text) => {
                        #[derive(Deserialize)]
                        struct Header {
                            owner: Attachment,
                        }
                        let header: Header = serde_json::from_str(text)
                            .map_err(|_| "Invalid SSH history projection.")?;
                        if header.owner != self.owner {
                            return Err("SSH history projection owner changed.".into());
                        }
                    }
                    Response::HistorySearch(reply) => {
                        let epoch = match reply {
                            HistorySearchResponse::Match { epoch, .. }
                            | HistorySearchResponse::PageMatch { epoch, .. }
                            | HistorySearchResponse::More { epoch, .. }
                            | HistorySearchResponse::End { epoch, .. } => *epoch,
                        };
                        if epoch != self.owner.epoch {
                            return Err("SSH history search owner changed.".into());
                        }
                        if let HistorySearchResponse::Match {
                            projection,
                            snapshot,
                            ..
                        } = reply
                        {
                            #[derive(Deserialize)]
                            struct Header {
                                owner: Attachment,
                            }
                            let header: Header = serde_json::from_str(
                                projection
                                    .as_deref()
                                    .ok_or("SSH search projection missing.")?,
                            )
                            .map_err(|_| "Invalid SSH search projection.")?;
                            if header.owner != self.owner || snapshot.epoch != self.owner.epoch {
                                return Err("SSH history search owner changed.".into());
                            }
                        }
                    }
                    Response::HistoryCopy(receipt) if receipt.owner != self.owner => {
                        return Err("SSH history selection owner changed.".into())
                    }
                    _ => {}
                }
                Ok(response)
            }
            Err(_) => {
                self.relay = None;
                self.clear_capabilities();
                Err("SSH history connection ended. Check the attachment before retrying.".into())
            }
        }
    }
}
pub(super) type SearchReply = HistorySearchResponse;
pub(super) type CopyReply = CopyReceipt;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_or_unbound_relay_cannot_claim_history_or_oldest_row_support() {
        let mut actor = super::super::reload_tests::terminal(std::time::Duration::ZERO);
        let session = actor.session.as_mut().unwrap();
        let mut status = json!({"projected_history_version":1,"history_navigation_version":1,"history_oldest_row":"1","inline_codex_history":true});
        session.apply_status(&mut status);
        assert!(status.get("projected_history_version").is_none());
        assert!(status.get("history_navigation_version").is_none());
        assert!(status.get("history_oldest_row").is_none());
        assert!(status.get("inline_codex_history").is_none());
    }
    #[test]
    fn new_history_requests_reject_stale_attachment_before_any_relay_reconnection() {
        let mut actor = super::super::reload_tests::terminal(std::time::Duration::ZERO);
        actor.pending_reload = None;
        let mut owner = actor.session.as_ref().unwrap().owner.clone();
        owner.generation += 1;
        let command = Command::HistoryProjected {
            owner,
            offset: 0,
            frame_version: 8,
            compact_offsets: true,
            anchor: None,
            shift: 0,
        };
        assert!(actor
            .dispatch(Action::Request { command }, None, "main")
            .unwrap_err()
            .contains("attachment changed"));
        assert!(actor.session.as_ref().unwrap().relay.is_none());
    }
}
