import { describe, expect, it, vi } from "vitest";
import { MulticaClient } from "../src/multica";

describe("MulticaClient", () => {
  it("binds the default fetch to globalThis for Workers compatibility", async () => {
    const workerFetch = function (this: typeof globalThis, _input: RequestInfo | URL, _init?: RequestInit) {
      expect(this).toBe(globalThis);
      return Promise.resolve(Response.json({ ok: true }));
    };
    vi.stubGlobal("fetch", workerFetch);

    try {
      const client = new MulticaClient(
        { MULTICA_API_URL: "https://multica.example" },
        { token: "secret", workspaceId: "workspace-1" },
      );

      await expect(client.getAgent("agent-1")).resolves.toEqual({ ok: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses the workspace query and bearer token for list requests", async () => {
    let seen: Request | undefined;
    const client = new MulticaClient(
      {
        MULTICA_API_URL: "https://multica.example",
      },
      { token: "secret", workspaceId: "workspace-1" },
      async (input, init) => {
        seen = new Request(input, init);
        return Response.json([{ id: "agent-1" }]);
      },
    );

    await expect(client.listAgents()).resolves.toEqual([{ id: "agent-1" }]);
    expect(seen?.url).toBe("https://multica.example/api/agents?workspace_id=workspace-1");
    expect(seen?.headers.get("authorization")).toBe("Bearer secret");
  });

  it("prefers the self-hosted server URL override", async () => {
    let seen: Request | undefined;
    const client = new MulticaClient(
      {
        MULTICA_API_URL: "https://api.multica.ai",
        MULTICA_SERVER_URL: "https://multica.internal.example/",
      },
      { token: "secret", workspaceId: "workspace-1" },
      async (input, init) => {
        seen = new Request(input, init);
        return Response.json({});
      },
    );

    await client.getAgent("agent-1");
    expect(seen?.url).toBe("https://multica.internal.example/api/agents/agent-1");
  });

  it("sends issue creation as JSON without invoking a local process", async () => {
    let seen: Request | undefined;
    const client = new MulticaClient(
      { MULTICA_API_URL: "https://multica.example" },
      { token: "secret", workspaceId: "workspace-1" },
      async (input, init) => {
        seen = new Request(input, init);
        return Response.json({ id: "issue-1" });
      },
    );

    await client.createIssue({ title: "Ship MCP", description: "Use fetch" });
    expect(seen?.method).toBe("POST");
    expect(seen?.url).toBe("https://multica.example/api/issues?workspace_id=workspace-1");
    expect(seen?.headers.get("x-workspace-id")).toBe("workspace-1");
    expect(await seen?.json()).toEqual({ title: "Ship MCP", description: "Use fetch" });
  });

  it("bounds upstream error details", async () => {
    const client = new MulticaClient(
      { MULTICA_API_URL: "https://multica.example" },
      { token: "secret", workspaceId: "workspace-1" },
      async () => new Response(JSON.stringify({ error: "upstream failed" }), { status: 502 }),
    );

    await expect(client.getAgent("agent-1")).rejects.toMatchObject({
      status: 502,
      message: "Multica API request failed (502): upstream failed",
    });
  });
});
