// The Supabase Management API and each project's Auth admin API. The access token comes from the
// environment (SUPABASE_ACCESS_TOKEN) and service-role keys are fetched per run, held in memory,
// never printed and never written anywhere.

import type { Config } from "./lib.ts";

const MANAGEMENT = "https://api.supabase.com/v1";

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export class Management {
  constructor(private token: string, private fetcher: Fetch = fetch) {}

  static fromEnv(fetcher: Fetch = fetch): Management {
    const token = Deno.env.get("SUPABASE_ACCESS_TOKEN");
    if (!token) throw new Error("set SUPABASE_ACCESS_TOKEN (a Supabase personal access token)");
    return new Management(token, fetcher);
  }

  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const response = await this.fetcher(`${MANAGEMENT}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json", ...init.headers },
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(
        `${init.method ?? "GET"} ${path.replace(/[a-z0-9]{20}/, "<ref>")}: ${response.status} ${text.slice(0, 200)}`,
      );
    }
    return response;
  }

  async authConfig(ref: string): Promise<Config> {
    return await (await this.request(`/projects/${ref}/config/auth`)).json();
  }

  async patchAuthConfig(ref: string, body: Config): Promise<Config> {
    return await (await this.request(`/projects/${ref}/config/auth`, { method: "PATCH", body: JSON.stringify(body) }))
      .json();
  }

  async serviceRoleKey(ref: string): Promise<string> {
    const keys: { name: string; api_key: string }[] = await (await this.request(
      `/projects/${ref}/api-keys?reveal=true`,
    )).json();
    const key = keys.find((k) => k.name === "service_role")?.api_key;
    if (!key) throw new Error("no service_role key on the project");
    return key;
  }
}

export interface AuthUser {
  id: string;
  email?: string;
}

/** One project's Auth admin API, with its service-role key. */
export class AuthAdmin {
  constructor(private ref: string, private key: string, private fetcher: Fetch = fetch) {}

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const response = await this.fetcher(`https://${this.ref}.supabase.co/auth/v1${path}`, {
      ...init,
      headers: {
        apikey: this.key,
        Authorization: `Bearer ${this.key}`,
        "Content-Type": "application/json",
        ...init.headers,
      },
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`${init.method ?? "GET"} auth/v1${path.split("?")[0]}: ${response.status} ${text.slice(0, 200)}`);
    }
    return response;
  }

  async users(): Promise<AuthUser[]> {
    const all: AuthUser[] = [];
    for (let page = 1;; page++) {
      const body: { users: AuthUser[] } = await (await this.request(`/admin/users?page=${page}&per_page=1000`)).json();
      all.push(...body.users);
      if (body.users.length < 1000) return all;
    }
  }

  async create(email: string, id?: string): Promise<AuthUser> {
    const body = { email, email_confirm: true, ...(id ? { id } : {}) };
    return await (await this.request("/admin/users", { method: "POST", body: JSON.stringify(body) })).json();
  }

  async delete(id: string): Promise<void> {
    await this.request(`/admin/users/${id}`, { method: "DELETE" });
  }
}
