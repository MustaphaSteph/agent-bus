import { setTimeout as delay } from "node:timers/promises";

class PresenceError extends Error {
  constructor(message: string, readonly transient = false) { super(message); }
}

type LeaseResponse = { lease_token?: unknown; expires_at?: unknown; server_time?: unknown };
type Options = { host: string; workspace: string; bearer: string; agent: string; session: string;
  signal: AbortSignal; lost: (error: Error) => void };

// One loop owns renewal. Never reopen on a fence or replay an ambiguous open.
export class ReceiverPresence {
  #lease?: string;
  #deadline = 0; // monotonic; never compare a remote timestamp with the client's wall clock
  #loop?: Promise<void>;
  #closing?: Promise<void>;
  #stop = new AbortController();
  #signal: AbortSignal;
  #url: string;
  constructor(private readonly opts: Options) {
    this.#signal = AbortSignal.any([opts.signal,this.#stop.signal]);
    this.#url = opts.host + "/api/workspaces/" + encodeURIComponent(opts.workspace) + "/receiver-presence";
  }
  async #post(action: "open"|"renew"|"close", signal: AbortSignal): Promise<LeaseResponse> {
    let response: Response;
    try {
      response = await fetch(this.#url, { method:"POST", redirect:"error", credentials:"omit", cache:"no-store", signal,
        headers:{authorization:"Bearer "+this.opts.bearer,"content-type":"application/json"},
        body:JSON.stringify({action,agent:this.opts.agent,session_id:this.opts.session,...(action==="open"?{}:{lease_token:this.#lease})}) });
    } catch { throw new PresenceError("Receiver presence request did not complete.",true); }
    if (!response.ok || action==="close") {
      void response.body?.cancel().catch(()=>{});
      if (!response.ok) throw new PresenceError("Receiver presence "+action+" refused (HTTP "+response.status+").",
        response.status===408 || response.status===429 || response.status>=500);
      return {};
    }
    let value: unknown;
    try { value=await response.json(); }
    catch (err) { throw new PresenceError("Invalid receiver presence response.", !(err instanceof SyntaxError)); }
    if (!value || typeof value!=="object" || Array.isArray(value)) throw new PresenceError("Invalid receiver presence response.");
    return value;
  }
  #accept(result: LeaseResponse, open: boolean, sent: number) {
    if (open || result.lease_token!==undefined) {
      if (typeof result.lease_token!=="string" || !result.lease_token.length || result.lease_token.length>4096 || /\s/.test(result.lease_token))
        throw new PresenceError("Invalid receiver presence lease.");
      this.#lease=result.lease_token;
    }
    const {expires_at,server_time}=result;
    if (typeof expires_at!=="number" || typeof server_time!=="number" || !Number.isSafeInteger(expires_at) ||
        !Number.isSafeInteger(server_time) || server_time<0 || expires_at<=server_time || expires_at-server_time>90000)
      throw new PresenceError("Invalid receiver presence lifetime.");
    // Request start, not response arrival: time on the wire consumes the lease.
    this.#deadline=sent+(expires_at-server_time);
    if (performance.now()>=this.#deadline) throw new PresenceError("Receiver presence expired in transit.");
  }
  async open() {
    this.#signal.throwIfAborted();
    const sent=performance.now();
    this.#accept(await this.#post("open",AbortSignal.any([this.#signal,AbortSignal.timeout(5000)])),true,sent);
    this.#signal.throwIfAborted();
    this.opts.signal.addEventListener("abort",this.#onStop,{once:true});
    this.#loop=this.#maintain().catch(err=>{
      if (!this.#signal.aborted) this.opts.lost(err instanceof PresenceError ? err : new Error("Receiver presence lost."));
    });
  }
  current(): string {
    this.#signal.throwIfAborted();
    if (!this.#lease || performance.now()>=this.#deadline) {
      const err=new PresenceError("Receiver presence expired; bridge stopped.");
      this.opts.lost(err);throw err;
    }
    return this.#lease;
  }
  async #maintain() {
    let retry=0;
    while (!this.#signal.aborted) {
      const remaining=this.#deadline-performance.now();
      if (remaining<=0) throw new PresenceError("Receiver presence expired; bridge stopped.");
      // For a short lease renew early. A transient failure never buys more time.
      const wait=retry ? Math.min(retry,remaining) : Math.min(30000,Math.max(1,Math.floor(remaining/2)));
      await delay(wait,undefined,{signal:this.#signal});
      const sent=performance.now();
      const budget=Math.min(5000,Math.floor(this.#deadline-sent));
      if (budget<=0) throw new PresenceError("Receiver presence expired; bridge stopped.");
      try {
        const result=await this.#post("renew",AbortSignal.any([this.#signal,AbortSignal.timeout(budget)]));
        if (performance.now()>=this.#deadline) throw new PresenceError("Receiver presence expired; bridge stopped.");
        this.#accept(result,false,sent);retry=0;
      } catch(err) {
        if (!(err instanceof PresenceError) || !err.transient) throw err;
        retry=retry ? Math.min(5000,retry*2) : 250;
      }
    }
  }
  #onStop=()=>{void this.close();};
  close() { return this.#closing??=this.#shutdown(); }
  async #shutdown() {
    this.opts.signal.removeEventListener("abort",this.#onStop);
    this.#stop.abort();await this.#loop;
    if (!this.#lease) return;
    try { await this.#post("close",AbortSignal.timeout(3000)); } catch { /* Server TTL bounds an unreachable close. */ }
    finally { this.#lease=undefined;this.#deadline=0; }
  }
}
