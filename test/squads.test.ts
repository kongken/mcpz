import { describe, expect, it } from "vitest";
import { MulticaClient } from "../src/multica";
import { registerTools } from "../src/tools";

type Handler = (args: unknown) => Promise<{ content: { text: string }[] }>;
type Responder = (request: Request) => Response | Promise<Response>;

const WORKSPACE = "workspace-test";
const TOKEN = "token-test";

// Real client + real tool registration, with only fetch stubbed.
function setup(responder: Responder) {
  const seen: Request[] = [];
  const client = new MulticaClient(
    { MULTICA_API_URL: "https://multica.example" },
    { token: TOKEN, workspaceId: WORKSPACE },
    async (input, init) => {
      const request = new Request(input, init);
      seen.push(request);
      return responder(request);
    },
  );
  const tools = new Map<string, { config: { description: string; inputSchema: Record<string, unknown> }; handler: Handler }>();
  const server = { registerTool: (name: string, config: never, handler: Handler) => tools.set(name, { config, handler }) };
  registerTools(server as never, client);
  const call = async (name: string, args: unknown = {}) => JSON.parse((await tools.get(name)!.handler(args)).content[0].text);
  return { seen, tools, call };
}

function expectScoped(request: Request) {
  expect(request.method).toBe("GET");
  expect(request.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  expect(request.headers.get("x-workspace-id")).toBe(WORKSPACE);
}

const SQUAD_TOOLS = ["list_multica_squads", "get_multica_squad", "list_multica_squad_members", "get_multica_squad_briefs"];

describe("squad tools", () => {
  it("registers the read-only squad tools with squad_id / agent_id inputs", () => {
    const { tools } = setup(() => Response.json({}));
    for (const name of SQUAD_TOOLS) expect(tools.has(name)).toBe(true);
    expect(Object.keys(tools.get("list_multica_squads")!.config.inputSchema)).toEqual([]);
    for (const name of SQUAD_TOOLS.slice(1)) expect(Object.keys(tools.get(name)!.config.inputSchema)).toContain("squad_id");
    expect(Object.keys(tools.get("get_multica_squad_briefs")!.config.inputSchema)).toContain("agent_id");
  });

  it("list_multica_squads returns every squad, including ones without issues", async () => {
    const squads = [
      { id: "squad-1", name: "Alpha", leader_id: "agent-1", member_count: 2 },
      { id: "squad-2", name: "Idle", leader_id: "agent-2", member_count: 0 },
    ];
    const { seen, call } = setup(() => Response.json(squads));
    await expect(call("list_multica_squads")).resolves.toEqual(squads);
    expect(seen).toHaveLength(1);
    expect(new URL(seen[0].url).pathname).toBe("/api/squads");
    expectScoped(seen[0]);
  });

  it("list_multica_squads handles an empty workspace", async () => {
    const { call } = setup(() => Response.json([]));
    await expect(call("list_multica_squads")).resolves.toEqual([]);
  });

  it("get_multica_squad returns leader, handoff mode and instructions", async () => {
    const squad = { id: "squad-1", name: "Alpha", leader_id: "agent-1", handoff_mode: "direct", instructions: "Be kind." };
    const { seen, call } = setup(() => Response.json(squad));
    await expect(call("get_multica_squad", { squad_id: "squad-1" })).resolves.toEqual(squad);
    expect(new URL(seen[0].url).pathname).toBe("/api/squads/squad-1");
    expectScoped(seen[0]);
  });

  it("get_multica_squad treats a missing handoff_mode as the original leader mode", async () => {
    const { call } = setup(() => Response.json({ id: "squad-1", leader_id: "agent-1", instructions: "" }));
    await expect(call("get_multica_squad", { squad_id: "squad-1" })).resolves.toMatchObject({ handoff_mode: "leader", instructions: "" });
  });

  it("encodes the squad id into the path", async () => {
    const { seen, call } = setup(() => Response.json({}));
    await call("get_multica_squad", { squad_id: "a/b" });
    expect(new URL(seen[0].url).pathname).toBe("/api/squads/a%2Fb");
  });

  it("list_multica_squad_members keeps the full roster including empty roles", async () => {
    const members = [
      { member_type: "agent", member_id: "agent-1", role: "lead" },
      { member_type: "agent", member_id: "agent-2", role: "" },
      { member_type: "member", member_id: "user-1", role: "" },
    ];
    const { seen, call } = setup(() => Response.json(members));
    await expect(call("list_multica_squad_members", { squad_id: "squad-1" })).resolves.toEqual(members);
    expect(new URL(seen[0].url).pathname).toBe("/api/squads/squad-1/members");
    expectScoped(seen[0]);
  });

  it("list_multica_squad_members handles an empty roster", async () => {
    const { call } = setup(() => Response.json([]));
    await expect(call("list_multica_squad_members", { squad_id: "squad-1" })).resolves.toEqual([]);
  });

  const briefs = [
    { member_id: "agent-1", is_leader: true, brief: "leader brief" },
    { member_id: "agent-2", is_leader: false, brief: "member brief" },
  ];

  it("get_multica_squad_briefs returns upstream briefs and handoff mode", async () => {
    const { seen, call } = setup(() => Response.json({ handoff_mode: "direct", briefs }));
    await expect(call("get_multica_squad_briefs", { squad_id: "squad-1" })).resolves.toEqual({ handoff_mode: "direct", briefs });
    expect(new URL(seen[0].url).pathname).toBe("/api/squads/squad-1/briefs");
    expectScoped(seen[0]);
  });

  it("get_multica_squad_briefs filters by agent and defaults handoff mode to leader", async () => {
    const { call } = setup(() => Response.json({ briefs }));
    await expect(call("get_multica_squad_briefs", { squad_id: "squad-1", agent_id: "agent-2" })).resolves.toEqual({
      handoff_mode: "leader",
      briefs: [briefs[1]],
    });
  });

  it("get_multica_squad_briefs rejects an agent that is not a squad member", async () => {
    const { call } = setup(() => Response.json({ briefs }));
    await expect(call("get_multica_squad_briefs", { squad_id: "squad-1", agent_id: "agent-9" })).rejects.toThrow(/not an agent member/);
  });

  it("get_multica_squad_briefs handles a squad with no agent briefs", async () => {
    const { call } = setup(() => Response.json({ handoff_mode: "leader", briefs: null }));
    await expect(call("get_multica_squad_briefs", { squad_id: "squad-1" })).resolves.toEqual({ handoff_mode: "leader", briefs: [] });
  });

  it("surfaces a missing permission (403) from briefs", async () => {
    const { call } = setup(() => Response.json({ error: "forbidden" }, { status: 403 }));
    await expect(call("get_multica_squad_briefs", { squad_id: "squad-1" })).rejects.toMatchObject({
      status: 403,
      message: "Multica API request failed (403): forbidden",
    });
  });

  it("surfaces a missing squad (404) from every squad tool", async () => {
    const { call } = setup(() => Response.json({ error: "squad not found" }, { status: 404 }));
    for (const name of SQUAD_TOOLS.slice(1)) {
      await expect(call(name, { squad_id: "missing" })).rejects.toMatchObject({
        status: 404,
        message: "Multica API request failed (404): squad not found",
      });
    }
  });
});
