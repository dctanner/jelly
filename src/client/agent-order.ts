import type { AgentRecord, Snapshot } from "../shared/types";

/** Latest activity used for inbox order: the latest assistant reply, or the
 * agent's creation time until it has replied, so new agents appear on top.
 * Prompts, tools and status changes do not affect order. */
export function agentActivityTime(
  agent: AgentRecord | undefined,
  previews: Snapshot["agentPreviews"],
): number {
  if (!agent) return -Infinity;
  for (const value of [previews?.[agent.id]?.createdAt, agent.createdAt]) {
    const time = Date.parse(value ?? "");
    if (Number.isFinite(time)) return time;
  }
  return -Infinity;
}

/** Copy before sorting so selection and other snapshot consumers are unchanged. */
export function sortAgentsByResponse(
  agents: readonly AgentRecord[],
  previews: Snapshot["agentPreviews"],
  messageIds: Snapshot["latestAssistantMessages"],
): AgentRecord[] {
  const times = new Map(
    agents.map((agent) => [agent.id, agentActivityTime(agent, previews)]),
  );
  return [...agents].sort((a, b) => {
    const left = times.get(a.id)!;
    const right = times.get(b.id)!;
    if (left !== right) return left < right ? 1 : -1;
    // Replies can share a millisecond; event IDs give them a stable order.
    // Remaining ties retain their existing order.
    return (messageIds[b.id] ?? 0) - (messageIds[a.id] ?? 0);
  });
}
