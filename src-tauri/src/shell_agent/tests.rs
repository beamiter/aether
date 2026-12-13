use super::*;
use serde_json::json;

fn task() -> Task {
    let owner = Attachment {
        session: "a".repeat(32),
        epoch: 1,
        generation: 1,
    };
    let mut task = Task::new(owner, (Counter::new(1).unwrap(), 1));
    task.session = AgentSession::new(3);
    task.session.submit_user("Show the last change").unwrap();
    task
}

fn attach_job(
    task: &mut Task,
) -> (
    AiCancellationToken,
    mpsc::Sender<Result<String, &'static str>>,
) {
    let (sender, result) = mpsc::channel();
    let cancel = AiCancellationToken::new();
    task.job = Some(Job {
        token: task.session.model_request_token().unwrap(),
        cancel: cancel.clone(),
        result,
    });
    (cancel, sender)
}

fn state(task: &Task) -> View {
    let Reply::View(view) = task.view() else {
        panic!("expected view")
    };
    view
}

#[test]
fn proposals_only_enter_review_and_stale_or_invalid_edits_are_rejected() {
    let mut task = task();
    let (_, tx) = attach_job(&mut task);
    tx.send(Ok(r#"{"action":"run","command":"git show"}"#.into()))
        .unwrap();
    task.finish(false);
    let view = state(&task);
    assert_eq!(view.phase, "review");
    assert_eq!(view.proposal.unwrap().command, "git show");
    let owner = task.owner.clone();
    let id = task.id;
    let version = task.version;
    let mut agent = ShellAgent {
        tasks: BTreeMap::from([(owner.session.clone(), task)]),
    };
    let local = Mutex::new(LocalSessions::default());
    let mut inspect = |owner: &Attachment, id, version, draft: &str| {
        agent.handle(
            owner.clone(),
            Request {
                task: Some(id),
                version: Some(version),
                action: Action::Inspect {
                    draft: draft.to_owned(),
                },
            },
            &local,
        )
    };
    assert!(matches!(
        inspect(&owner, id, version, "git log"),
        Ok(Reply::Inspection { risk: None })
    ));
    assert!(matches!(
        inspect(&owner, id, version, "git reset --hard"),
        Ok(Reply::Inspection { risk: Some(_) })
    ));
    for invalid in [
        "",
        "  ",
        "echo a\necho b",
        "echo \u{202e}abc",
        "echo \x1b[2J",
        "a\tb",
    ] {
        assert!(inspect(&owner, id, version, invalid).is_err());
    }
    assert!(inspect(&owner, Uuid::new_v4(), version, "pwd").is_err());
    assert!(inspect(&owner, id, version - 1, "pwd").is_err());
    let changed = Attachment {
        generation: 2,
        ..owner.clone()
    };
    assert!(inspect(&changed, id, version, "pwd").is_err());
    let task = agent.tasks.get_mut(&owner.session).unwrap();
    assert!(task
        .deliver(Delivery::Edit("pwd"), &mut LocalSessions::default())
        .is_err());
    task.prompt = None;
    let stale = state(task);
    assert!(stale.proposal.unwrap().stale);
    assert_eq!(stale.message, Some(PROMPT_CHANGED));
    assert_eq!(
        task.deliver(Delivery::Edit("pwd"), &mut LocalSessions::default())
            .unwrap_err(),
        PROMPT_CHANGED
    );
    assert_eq!(task.proposal().unwrap().1, "git show");
    assert_eq!(task.version, version);
}

#[test]
fn stopping_and_retiring_cancel_the_worker_and_drop_late_replies() {
    let mut task = task();
    let (token, old) = attach_job(&mut task);
    task.finish(false);
    assert_eq!(state(&task).phase, "pending");
    task.finish(true);
    assert!(token.is_cancelled() && state(&task).retry);
    assert!(old.send(Ok("late reply".into())).is_err());
    task.session.retry_model().unwrap();
    let (token, pending) = attach_job(&mut task);
    let request = Request {
        task: Some(task.id),
        version: Some(0),
        action: Action::Stop,
    };
    let owner = task.owner.clone();
    let mut agent = ShellAgent {
        tasks: BTreeMap::from([(owner.session.clone(), task)]),
    };
    agent
        .handle(owner, request, &Mutex::new(LocalSessions::default()))
        .unwrap();
    assert!(!token.is_cancelled());
    agent.retire();
    assert!(token.is_cancelled() && agent.tasks.is_empty());
    assert!(pending.send(Ok("late reply".into())).is_err());
}

#[test]
fn malformed_and_interrupted_replies_can_be_retried_without_proposing_raw_text() {
    let mut task = task();
    let (_, tx) = attach_job(&mut task);
    tx.send(Ok("echo unreviewed".into())).unwrap();
    task.finish(false);
    let view = state(&task);
    assert!(view.retry && view.proposal.is_none());
    task.session.retry_model().unwrap();
    drop(attach_job(&mut task));
    task.finish(false);
    assert!(state(&task).retry && task.proposal().is_err());
    task.session.retry_model().unwrap();
    let (_, tx) = attach_job(&mut task);
    tx.send(Ok(r#"{"action":"say","message":"Which branch?"}"#.into()))
        .unwrap();
    task.finish(false);
    let view = state(&task);
    assert!(!view.retry && view.proposal.is_none());
    assert_eq!(view.turns.last().unwrap().text, "Which branch?");
}

#[test]
fn parking_cancels_work_and_reopening_never_rebinds_a_proposal_to_a_new_attachment() {
    let mut first = task();
    let mut second = task();
    second.owner.session = "b".repeat(32);
    let (cancel, late) = attach_job(&mut first);
    let (_, reply) = attach_job(&mut second);
    reply
        .send(Ok(r#"{"action":"run","command":"pwd"}"#.into()))
        .unwrap();
    second.finish(false);
    let original = first.owner.clone();
    let id = first.id;
    let mut agent = ShellAgent {
        tasks: BTreeMap::from([
            (original.session.clone(), first),
            (second.owner.session.clone(), second),
        ]),
    };
    let local = Mutex::new(LocalSessions::default());
    agent
        .handle(
            original.clone(),
            Request {
                task: Some(id),
                version: None,
                action: Action::Park,
            },
            &local,
        )
        .unwrap();
    assert!(cancel.is_cancelled() && late.send(Ok("late reply".into())).is_err());
    assert!(agent.tasks[&original.session].parked);
    assert!(agent
        .handle(
            original,
            Request {
                task: Some(id),
                version: None,
                action: Action::Refresh
            },
            &local
        )
        .is_err());
    let second = agent.tasks.get_mut(&"b".repeat(32)).unwrap();
    assert!(!state(second).proposal.unwrap().stale);
    let task = second.id;
    let old = second.owner.clone();
    second.reopen(
        Attachment {
            generation: 2,
            ..old.clone()
        },
        (Counter::new(1).unwrap(), 1),
    );
    assert_eq!(second.id, task);
    assert!(state(second).proposal.unwrap().stale);
    agent
        .handle(
            old,
            Request {
                task: Some(task),
                version: None,
                action: Action::Discard,
            },
            &local,
        )
        .unwrap();
    assert_eq!(
        agent.tasks.len(),
        2,
        "old attachment cannot discard a reopened task"
    );
    agent.retire();
    assert!(agent.tasks.is_empty());
}

#[test]
fn ipc_has_no_execute_observe_or_context_injection_action() {
    for invalid in [
        json!({"kind":"approve"}),
        json!({"kind":"run","draft":"pwd"}),
        json!({"kind":"observe","output":"spoofed"}),
        json!({"kind":"send","text":"pwd","cwd":"/home"}),
        json!({"kind":"insert","draft":"pwd","execute":true}),
    ] {
        assert!(serde_json::from_value::<Request>(invalid).is_err());
    }
    assert!(serde_json::from_value::<Request>(json!({"kind":"open"})).is_ok());
}
