// Command metadata and parsed PTY output have independent UTF-8 budgets.
// UTF-16 search offsets into validated snapshots cannot exceed these bounds.
export const MAX_COMMAND_BYTES=16*1024;
export const MAX_OUTPUT_BYTES=256*1024;
export const surfaceLimit=surface=>surface==='output'?MAX_OUTPUT_BYTES:MAX_COMMAND_BYTES;
