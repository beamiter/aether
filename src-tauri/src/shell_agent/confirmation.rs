use super::{
    check_draft, Attachment, Delivery, LocalSessions, Reply, ShellAgent, Task, Uuid,
    PROMPT_CHANGED, STALE,
};
use crate::command_confirmation::{ask, Guard, Purpose};
use std::sync::{Arc, Mutex};
#[derive(Clone)]
struct Target {
    owner: Attachment,
    task: Uuid,
    version: u32,
}

impl Target {
    fn resolve<'a>(&self, agent: &'a mut ShellAgent) -> Result<&'a mut Task, String> {
        let task = agent
            .tasks
            .get_mut(&self.owner.session)
            .filter(|task| {
                task.owner == self.owner
                    && task.id == self.task
                    && task.version == self.version
                    && !task.parked
                    && task.job.is_none()
            })
            .ok_or(STALE)?;
        task.proposal()?;
        task.prompt.ok_or(PROMPT_CHANGED)?;
        Ok(task)
    }
}

pub(super) async fn review<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    agent: Arc<Mutex<ShellAgent>>,
    sessions: Arc<Mutex<LocalSessions>>,
    owner: Attachment,
    task: Option<Uuid>,
    version: Option<u32>,
    draft: String,
) -> Result<Reply, String> {
    check_draft(&draft)?;
    let target = Target {
        owner,
        task: task.ok_or(STALE)?,
        version: version.ok_or(STALE)?,
    };
    let guard = Guard::claim()?;
    let expected = target.clone();
    let terminals = sessions.clone();
    crate::run_bridge(agent.clone(), move |state| {
        let task = expected.resolve(state)?;
        let mut locked = terminals
            .lock()
            .map_err(|_| "Local terminals unavailable.")?;
        if task.prompt != Some(locked.agent_prompt(&expected.owner)?) {
            return Err(PROMPT_CHANGED.into());
        }
        Ok(())
    })
    .await?;
    let Some(approval) = ask(&guard, window, target.owner.epoch, Purpose::Agent, draft).await?
    else {
        return Ok(Reply::Cancelled { cancelled: true });
    };
    crate::run_bridge(agent, move |state| {
        let task = target.resolve(state)?;
        let mut locked = sessions
            .lock()
            .map_err(|_| "Local terminals unavailable.")?;
        task.deliver(Delivery::Confirmed(approval), &mut locked)?;
        Ok(task.view())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn confirmation_never_follows_a_new_task_version_or_attachment() {
        let owner = Attachment {
            session: "c".repeat(32),
            epoch: 2,
            generation: 1,
        };
        let mut task = Task::new(owner.clone(), (super::super::Counter::new(4).unwrap(), 1));
        task.session.submit_user("Example").unwrap();
        task.session
            .accept_model_reply(r#"{"action":"run","command":"pwd"}"#)
            .unwrap();
        let target = Target {
            owner: owner.clone(),
            task: task.id,
            version: task.version,
        };
        let mut agent = ShellAgent::default();
        agent.tasks.insert(owner.session.clone(), task);
        assert!(target.resolve(&mut agent).is_ok());
        let mut other = target.clone();
        other.owner.generation += 1;
        assert!(other.resolve(&mut agent).is_err());
        assert!(Target {
            task: Uuid::new_v4(),
            ..target.clone()
        }
        .resolve(&mut agent)
        .is_err());
        assert!(Target {
            version: 1,
            ..target.clone()
        }
        .resolve(&mut agent)
        .is_err());
        target.resolve(&mut agent).unwrap().park();
        assert!(target.resolve(&mut agent).is_err());
    }
}
