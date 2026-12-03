const utf8 = new TextEncoder();

export function installEvaWorkspaceContext(document, act) {
  const byId = id => document.getElementById(id);
  const root = byId('eva-workspace-context');
  const status = byId('eva-workspace-status');
  const body = byId('eva-workspace-body');
  const question = byId('eva-workspace-question');
  const send = byId('eva-workspace-send');
  const cancel = byId('eva-workspace-cancel');
  let current = null, token = null, blocked = false;

  function controls() {
    const pending = !current || blocked || !current.ready;
    question.disabled = !current || blocked;
    send.disabled = pending || !question.value.trim() || utf8.encode(question.value).length > 8192;
    cancel.disabled = !current || blocked;
  }

  function reset() {
    current = null;
    token = null;
    question.value = '';
    body.textContent = '';
    root.hidden = true;
    controls();
  }

  function packetText(packet, revision = packet.revision) {
    const sections = [
      `Project · ${packet.project_id}`,
      `Conversation · ${packet.conversation} · revision ${revision}`,
      ...[['Goal', packet.goal], ['Completed', packet.completed],
        ['Remaining', packet.remaining], ['Constraints', packet.constraints]]
        .map(([name, text]) => `${name}\n${text}`),
    ];
    for (const material of packet.materials) {
      const source = material.source;
      sections.push([
        `${material.label || material.kind} · ${material.id} · ${material.kind}`,
        source ? `Source · ${source.conversation} · ${source.event_id} · revision ${source.revision}` : 'Authored material',
        material.truncated ? 'Coverage · source excerpt is truncated' : 'Coverage · complete saved material',
        material.text,
      ].join('\n'));
    }
    return sections.join('\n\n');
  }

  function update(view, busy) {
    blocked = busy || !view?.connected || !!view?.conversation_reset_pending ||
      !!view?.project_conversation_pending || !!view?.lines?.some(line => line.pending);
    const review = view?.workspace_review;
    const next = view?.connected && view.workspace_context_supported && review &&
      Number.isSafeInteger(view.scope_revision) ? `${view.scope_revision}:${review.packet_id}` : null;
    if (!next) reset();
    else {
      if (next !== token) question.value = '';
      token = next;
      current = {...review, scope_revision: view.scope_revision};
      body.textContent = packetText(review.packet, review.revision);
      root.hidden = false;
    }
    status.textContent = view?.workspace_status ?? '';
    controls();
  }

  question.addEventListener('input', controls);
  send.addEventListener('click', async () => {
    controls();
    if (send.disabled) return;
    const reviewed = current, text = question.value, previous = token;
    const accepted = await act({
      operation: 'submit_workspace_context', scope_revision: reviewed.scope_revision,
      packet_id: reviewed.packet_id, text,
    });
    if (accepted && token === previous && question.value === text) question.value = '';
    controls();
  });
  function cancelAction() {
    return current ? {operation: 'cancel_workspace_context', scope_revision: current.scope_revision,
      packet_id: current.packet_id} : null;
  }
  cancel.addEventListener('click', () => {
    if (!current || blocked) return;
    void act(cancelAction());
  });
  return {update, reset, question, cancelAction};
}
