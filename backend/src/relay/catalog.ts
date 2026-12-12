/** Public, installable integration surfaces. Native answers require the full acceptance proof. */
export const hookEvents = {
  codex: ['SessionStart', 'Stop', 'SessionEnd', 'PreToolUse'],
  claude: ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure',
    'PermissionRequest', 'Notification', 'Stop', 'SessionEnd', 'SubagentStart', 'SubagentStop', 'PreCompact'],
  antigravity: ['SessionStart', 'PreInvocation', 'PostInvocation', 'PreToolUse', 'PostToolUse', 'Stop'],
  qoder: ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure',
    'PermissionRequest', 'Notification', 'Stop', 'SessionEnd', 'SubagentStart', 'SubagentStop', 'PreCompact'],
} as const;
export const harnessIds = ['deepseek', 'codex', 'claude', 'antigravity', 'qoder'] as const;
export type Harness = typeof harnessIds[number];
export type HookHarness = keyof typeof hookEvents;
export const isHarness = (value: unknown): value is Harness => typeof value === 'string' && harnessIds.includes(value as Harness);
export const isHookHarness = (value: unknown): value is HookHarness => typeof value === 'string' && Object.hasOwn(hookEvents, value);
export const nativeAnswerSupport = {
  deepseek: { status: 'verified', reason: 'Original tool result verified with both native and Relay forms available.' },
  codex: { status: 'unverified', reason: 'Lifecycle hooks observe normal Desktop sessions. No verified native question reply interface.' },
  claude: { status: 'failed', reason: 'Claude Desktop’s Code tab requires an account upgrade on this Mac. The documented pre-tool answer hook also runs before the native form; simultaneous native and Relay answering is unverified.' },
  antigravity: { status: 'failed', reason: 'App hooks gate ask_question but expose no native answer endpoint after the desktop form opens. Plugins package the same hooks. The earlier timed denial and CLI follow-up attempts do not meet native-answer requirements.' },
  qoder: { status: 'failed', reason: 'The documented desktop hooks can observe or gate tools. No supported pending desktop question reply endpoint is exposed by hooks or plugins; SDK input callbacks own separate sessions.' },
} as const;
