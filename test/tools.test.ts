import { describe, expect, it, vi } from "vitest";
import type { MulticaClient } from "../src/multica";
import { registerTools } from "../src/tools";

type Handler = (args: unknown) => Promise<{ content: { text: string }[] }>;

function setup(agents: unknown = []) {
  const tools = new Map<string, { config: { inputSchema: Record<string, unknown> }; handler: Handler }>();
  const server = { registerTool: (name: string, config: never, handler: Handler) => tools.set(name, { config, handler }) };
  const client = {
    updateIssue: vi.fn().mockResolvedValue({}),
    createIssue: vi.fn().mockResolvedValue({}),
    listAgents: vi.fn().mockResolvedValue(agents),
  };
  registerTools(server as never, client as unknown as MulticaClient);
  const call = (name: string, args: unknown) => tools.get(name)!.handler(args);
  return { tools, client, call };
}

describe("assignee handling", () => {
  it("exposes assignee_type / to_type in tool schemas so they are not stripped", () => {
    const { tools } = setup();
    for (const name of ["create_multica_issue", "update_multica_issue"]) {
      expect(Object.keys(tools.get(name)!.config.inputSchema)).toContain("assignee_type");
    }
    expect(Object.keys(tools.get("assign_multica_issue")!.config.inputSchema)).toContain("to_type");
  });

  it("assign sends assignee_type together with assignee_id", async () => {
    const { client, call } = setup();
    await call("assign_multica_issue", { issue_id: "issue-1", to_id: "agent-1", to_type: "agent" });
    expect(client.updateIssue).toHaveBeenCalledWith("issue-1", { assignee_type: "agent", assignee_id: "agent-1" });
    expect(client.listAgents).not.toHaveBeenCalled();
  });

  it("assign infers agent type when to_id is a known agent", async () => {
    const { client, call } = setup([{ id: "agent-1" }]);
    await call("assign_multica_issue", { issue_id: "issue-1", to_id: "agent-1" });
    expect(client.updateIssue).toHaveBeenCalledWith("issue-1", { assignee_type: "agent", assignee_id: "agent-1" });
  });

  it("assign without to_type rejects locally when the id is not a known agent", async () => {
    const { client, call } = setup([{ id: "other" }]);
    await expect(call("assign_multica_issue", { issue_id: "issue-1", to_id: "user-1" })).rejects.toThrow(/to_type/);
    expect(client.updateIssue).not.toHaveBeenCalled();
  });

  it("unassign clears both fields", async () => {
    const { client, call } = setup();
    await call("assign_multica_issue", { issue_id: "issue-1", unassign: true });
    expect(client.updateIssue).toHaveBeenCalledWith("issue-1", { assignee_type: null, assignee_id: null });
  });

  it("update forwards assignee_type with assignee_id", async () => {
    const { client, call } = setup();
    await call("update_multica_issue", { issue_id: "issue-1", assignee_id: "agent-1", assignee_type: "agent" });
    expect(client.updateIssue).toHaveBeenCalledWith("issue-1", { assignee_type: "agent", assignee_id: "agent-1" });
  });

  it("update and create reject a lone assignee_id or assignee_type", async () => {
    const { client, call } = setup();
    await expect(call("update_multica_issue", { issue_id: "issue-1", assignee_id: "agent-1" })).rejects.toThrow(/together/);
    await expect(call("update_multica_issue", { issue_id: "issue-1", assignee_type: "agent" })).rejects.toThrow(/together/);
    await expect(call("create_multica_issue", { title: "t", assignee_id: "agent-1" })).rejects.toThrow(/together/);
    expect(client.updateIssue).not.toHaveBeenCalled();
    expect(client.createIssue).not.toHaveBeenCalled();
  });

  it("create sends both assignee fields", async () => {
    const { client, call } = setup();
    await call("create_multica_issue", { title: "t", assignee_id: "agent-1", assignee_type: "agent" });
    expect(client.createIssue).toHaveBeenCalledWith({ title: "t", assignee_type: "agent", assignee_id: "agent-1" });
  });

  it("update without assignee fields still works", async () => {
    const { client, call } = setup();
    await call("update_multica_issue", { issue_id: "issue-1", title: "new" });
    expect(client.updateIssue).toHaveBeenCalledWith("issue-1", { title: "new" });
  });
});
