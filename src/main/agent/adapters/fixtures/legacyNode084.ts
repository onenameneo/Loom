import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Message, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { createLoomContextCheckpoint, type LoomUiMessage } from "../../core/messages";
import type { FrozenNodeContext } from "../../core/context";
import type { Seed } from "../../core/graph";
import type { Store } from "../../../store/store";

export interface LegacyNode084Fixture {
  projectId: string;
  sessionId: string;
  parentNodeId: string;
  childNodeId: string;
  systemPrompt: string;
  seed: Seed;
  frozenContext: FrozenNodeContext;
  /** Messages persisted on the child node under Pi 0.84.4. */
  childMessages: AgentMessage[];
  /** Post-fork parent message that must never leak into the child projection. */
  laterParentText: string;
  /** Expected roles/markers in projected LLM context before a new prompt. */
  expectedProjectedMarkers: string[];
}

/**
 * Sanitized synthetic fixture representing a Loom canvas branch persisted under
 * `@earendil-works/pi-agent-core@0.84.4` + `@earendil-works/pi-ai@0.84.4`.
 * Includes frozen parent context, seed, UI-only message, a valid checkpoint,
 * and an uncovered turn with paired toolCall/toolResult messages.
 */
export function seedLegacyNode084Fixture(store: Store): LegacyNode084Fixture {
  const project = store.listProjects()[0] ?? store.createProject("Legacy Project");
  const session = store.createSession(project.id, "Legacy 0.84.4 Session");

  const parentUser: UserMessage = {
    role: "user",
    content: "Parent question before fork.",
    timestamp: 1000,
  };
  const parentAssistant: AssistantMessage = {
    role: "assistant",
    content: [{ type: "text", text: "Parent answer before fork: focus on cache stability." }],
    api: "openai-responses",
    provider: "openai",
    model: "gpt-5.4",
    usage: {
      input: 12,
      output: 9,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 21,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 1001,
  };
  const laterParentText = "PARENT_AFTER_FORK_SECRET_SHOULD_NOT_LEAK";
  const parentLaterUser: UserMessage = {
    role: "user",
    content: laterParentText,
    timestamp: 2000,
  };

  const parent = store.createNode({ sessionId: session.id, title: "Parent Node" });
  store.appendMessages(parent.id, [
    { id: "p-0", seq: 0, role: "user", content: parentUser },
    { id: "p-1", seq: 1, role: "assistant", content: parentAssistant },
    { id: "p-2", seq: 2, role: "user", content: parentLaterUser },
  ]);

  const seed: Seed = { text: "cache stability", from: "p-1", parent: parent.id };
  const frozenContext: FrozenNodeContext = {
    version: 1,
    messages: [parentUser, parentAssistant],
  };

  const systemPrompt = "Legacy child system prompt: stay concise and grounded.";
  const child = store.createNode({
    sessionId: session.id,
    parentId: parent.id,
    title: "Child Branch 0.84.4",
    seed,
    frozenContext,
  });
  store.updateNode(child.id, { systemPrompt });

  const coveredUser: UserMessage = {
    role: "user",
    content: "COVERED_OLD_USER_TURN_0",
    timestamp: 1100,
  };
  const coveredAssistant: AssistantMessage = {
    role: "assistant",
    content: [{ type: "text", text: "COVERED_OLD_ASSISTANT_TURN_0" }],
    api: "openai-responses",
    provider: "openai",
    model: "gpt-5.4",
    usage: {
      input: 20,
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 30,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 1101,
  };
  const uiNotice: LoomUiMessage = {
    role: "loomUi",
    kind: "notice",
    content: "UI_ONLY_NOTICE_MUST_NOT_REACH_MODEL",
    timestamp: 1102,
  };
  const checkpoint = createLoomContextCheckpoint({
    id: "ckpt-084-1",
    nodeId: child.id,
    createdAt: 1103,
    reason: "threshold",
    summary: "LEGACY_CHECKPOINT_SUMMARY: earlier branch discussion settled on cache keys.",
    coverage: { fromSeq: 0, toSeq: 1 },
    retainedTail: { fromSeq: 4, toSeq: 7 },
    diagnostics: {
      before: { tokens: 1200, exact: false },
      after: { tokens: 420, exact: false },
    },
  });
  const uncoveredUser: UserMessage = {
    role: "user",
    content: "Check the current clock via tool.",
    timestamp: 1200,
  };
  const uncoveredToolCall: AssistantMessage = {
    role: "assistant",
    content: [
      {
        type: "toolCall",
        id: "legacy-tc-1",
        name: "calc",
        arguments: { expression: "2 + 2" },
      },
    ],
    api: "openai-responses",
    provider: "openai",
    model: "gpt-5.4",
    usage: {
      input: 40,
      output: 15,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 55,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp: 1201,
  };
  const uncoveredToolResult: ToolResultMessage = {
    role: "toolResult",
    toolCallId: "legacy-tc-1",
    toolName: "calc",
    content: [{ type: "text", text: "4" }],
    isError: false,
    timestamp: 1202,
  };
  const uncoveredFinalAssistant: AssistantMessage = {
    role: "assistant",
    content: [{ type: "text", text: "The result is 4." }],
    api: "openai-responses",
    provider: "openai",
    model: "gpt-5.4",
    usage: {
      input: 55,
      output: 8,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 63,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 1203,
  };

  const childMessages: AgentMessage[] = [
    coveredUser,
    coveredAssistant,
    uiNotice,
    checkpoint as unknown as AgentMessage,
    uncoveredUser,
    uncoveredToolCall,
    uncoveredToolResult,
    uncoveredFinalAssistant,
  ];

  store.appendMessages(
    child.id,
    childMessages.map((content, seq) => ({
      id: `c-${seq}`,
      seq,
      role: String((content as { role: string }).role),
      content,
    })),
  );

  return {
    projectId: project.id,
    sessionId: session.id,
    parentNodeId: parent.id,
    childNodeId: child.id,
    systemPrompt,
    seed,
    frozenContext,
    childMessages,
    laterParentText,
    expectedProjectedMarkers: [
      "Parent question before fork.",
      "Parent answer before fork: focus on cache stability.",
      "「cache stability」",
      "LEGACY_CHECKPOINT_SUMMARY: earlier branch discussion settled on cache keys.",
      "Check the current clock via tool.",
      "The result is 4.",
    ],
  };
}
