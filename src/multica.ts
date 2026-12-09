import type { Env } from "./env";

const DEFAULT_API_URL = "https://api.multica.ai";
const REQUEST_TIMEOUT_MS = 20_000;

export class MulticaApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "MulticaApiError";
  }
}

export type JsonObject = Record<string, unknown>;

export interface MulticaCredentials {
  token: string;
  workspaceId: string;
}

export class MulticaClient {
  constructor(
    private readonly env: Env,
    private readonly credentials: MulticaCredentials,
    private readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}

  async request<T = unknown>(
    path: string,
    init: RequestInit = {},
    query: Record<string, unknown> = {},
  ): Promise<T> {
    const url = new URL(path, this.env.MULTICA_SERVER_URL || this.env.MULTICA_API_URL || DEFAULT_API_URL);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== "") url.searchParams.set(key, Array.isArray(value) ? value.join(",") : String(value));
    }

    const headers = new Headers(init.headers);
    headers.set("accept", "application/json");
    if (init.body !== undefined) headers.set("content-type", "application/json");
    headers.set("authorization", `Bearer ${this.credentials.token}`);
    // Multica resolves the workspace from this header (same as the CLI); the
    // `workspace_id` query parameter is only honoured by some read endpoints,
    // so write endpoints such as POST /api/issues rejected requests with 400.
    headers.set("x-workspace-id", this.credentials.workspaceId);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await this.fetcher(url, { ...init, headers, signal: controller.signal });
      const text = await response.text();
      if (!response.ok) {
        let detail = text.slice(0, 500);
        try {
          const body = JSON.parse(text) as JsonObject;
          detail = typeof body.error === "string" ? body.error : detail;
        } catch {
          // Keep the bounded response text for non-JSON errors.
        }
        throw new MulticaApiError(`Multica API request failed (${response.status}): ${detail}`, response.status);
      }
      if (!text) return {} as T;
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new MulticaApiError("Multica API returned invalid JSON", response.status);
      }
    } catch (error) {
      if (error instanceof MulticaApiError) throw error;
      if (error instanceof DOMException && error.name === "AbortError") {
        throw new MulticaApiError("Multica API request timed out");
      }
      throw new MulticaApiError(`Multica API request failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      clearTimeout(timeout);
    }
  }

  private workspaceQuery(extra: Record<string, unknown> = {}) {
    return { ...extra, workspace_id: this.credentials.workspaceId };
  }

  listAgents(includeArchived = false) {
    return this.request("/api/agents", {}, this.workspaceQuery({ include_archived: includeArchived || undefined }));
  }

  getAgent(agentId: string) {
    return this.request(`/api/agents/${encodeURIComponent(agentId)}`);
  }

  createAgent(input: JsonObject) {
    return this.request("/api/agents", json("POST", input), this.workspaceQuery());
  }

  updateAgent(agentId: string, input: JsonObject) {
    return this.request(`/api/agents/${encodeURIComponent(agentId)}`, json("PUT", input));
  }

  archiveAgent(agentId: string) {
    return this.request(`/api/agents/${encodeURIComponent(agentId)}/archive`, { method: "POST" });
  }

  restoreAgent(agentId: string) {
    return this.request(`/api/agents/${encodeURIComponent(agentId)}/restore`, { method: "POST" });
  }

  // Squad endpoints are read-only here and mirror the official CLI
  // (server/cmd/multica/cmd_squad.go): the workspace comes from X-Workspace-ID.
  listSquads() {
    return this.request("/api/squads");
  }

  async getSquad(squadId: string) {
    const squad = await this.request<JsonObject>(`/api/squads/${encodeURIComponent(squadId)}`);
    return withHandoffMode(squad);
  }

  listSquadMembers(squadId: string) {
    return this.request(`/api/squads/${encodeURIComponent(squadId)}/members`);
  }

  /**
   * Squad context Multica appends to each agent's instructions. Requires the
   * manage-squad permission upstream (403 is surfaced as MulticaApiError).
   * Filtering by agent is done client-side, like the CLI's `--agent`.
   */
  async getSquadBriefs(squadId: string, agentId?: string) {
    const resp = await this.request<{ handoff_mode?: string; briefs?: JsonObject[] | null }>(
      `/api/squads/${encodeURIComponent(squadId)}/briefs`,
    );
    let briefs = Array.isArray(resp?.briefs) ? resp.briefs : [];
    if (agentId) {
      briefs = briefs.filter((brief) => brief.member_id === agentId);
      if (briefs.length === 0) {
        throw new MulticaApiError(`agent ${agentId} is not an agent member of this squad`, 404);
      }
    }
    return withHandoffMode({ handoff_mode: resp?.handoff_mode, briefs });
  }

  listIssues(input: JsonObject) {
    return this.request("/api/issues", {}, this.workspaceQuery(input));
  }

  getIssue(issueId: string) {
    return this.request(`/api/issues/${encodeURIComponent(issueId)}`);
  }

  createIssue(input: JsonObject) {
    return this.request("/api/issues", json("POST", input), this.workspaceQuery());
  }

  updateIssue(issueId: string, input: JsonObject) {
    return this.request(`/api/issues/${encodeURIComponent(issueId)}`, json("PUT", input));
  }

  listComments(issueId: string, input: JsonObject = {}) {
    const { roots_only, ...rest } = input;
    return this.request(`/api/issues/${encodeURIComponent(issueId)}/comments`, {}, roots_only ? { roots_only: true, ...rest } : { fold: true, ...rest });
  }

  addComment(issueId: string, input: JsonObject) {
    return this.request(`/api/issues/${encodeURIComponent(issueId)}/comments`, json("POST", input));
  }

  searchIssues(input: JsonObject) {
    const { query, ...rest } = input;
    return this.request("/api/issues/search", {}, { q: query, ...rest });
  }

  issueSubresource(issueId: string, suffix: string, init: RequestInit = {}, query: JsonObject = {}) {
    return this.request(`/api/issues/${encodeURIComponent(issueId)}/${suffix}`, init, query);
  }

  agentSubresource(agentId: string, suffix: string, init: RequestInit = {}, query: JsonObject = {}) {
    return this.request(`/api/agents/${encodeURIComponent(agentId)}/${suffix}`, init, query);
  }
}

// A server that predates handoff_mode behaves as the original "leader" mode.
function withHandoffMode<T extends JsonObject>(value: T): T {
  return { ...value, handoff_mode: value.handoff_mode || "leader" };
}

function json(method: string, body: JsonObject): RequestInit {
  return { method, body: JSON.stringify(body) };
}
