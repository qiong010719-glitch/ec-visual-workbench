import crypto from "node:crypto";
/** Run in the Electron main process. Supply encrypted storage; never expose a provider/service key. */
export class CommercialClient {
  constructor({ origin, tokenStore, fetcher = fetch }) {
    const url = new URL(origin);
    if (
      url.username || url.password ||
      (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))
    )
      throw new Error("Commercial service must use HTTPS outside loopback");
    if (!tokenStore?.read || !tokenStore?.write || !tokenStore?.clear)
      throw new Error("Encrypted token storage adapter is required");
    this.origin = url.origin;
    this.store = tokenStore;
    this.fetcher = fetcher;
    this.pairing = null;
  }
  async request(route, body, { authenticated = true } = {}) {
    const token = authenticated ? await this.store.read() : null;
    if (authenticated && !token) throw new Error("请先连接商业账号");
    const headers = {};
    if (token) headers.authorization = "Bearer " + token;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let response;
    try {
      response = await this.fetcher(this.origin + "/api/" + route, {
        method: body === undefined ? "GET" : "POST",
        headers,
        redirect: "error",
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(route === "desktop/ai" ? 210000 : 20000),
      });
    } catch {
      throw Object.assign(
        new Error("请求结果未确认，请保留任务标识并核对；不要自动重复提交。"),
        { unknown: true },
      );
    }
    if (response.status === 401) await this.store.clear();
    let result;
    try { result = await response.json(); }
    catch { throw Object.assign(new Error("商业服务响应无法确认，请稍后核对。"), { status: response.status, unknown: true }); }
    if (!response.ok)
      throw Object.assign(new Error(result.error || "商业服务请求失败"), {
        status: response.status,
      });
    return result;
  }
  async beginPairing(name) {
    const verifier = crypto.randomBytes(32).toString("base64url"),
      challenge = crypto
        .createHash("sha256")
        .update(verifier)
        .digest("base64url");
    const data = await this.request(
      "desktop/pair",
      { name, challenge },
      { authenticated: false },
    );
    this.pairing = { ...data, verifier };
    const verification = new URL(data.verificationUri);
    if (verification.origin !== this.origin || verification.pathname !== "/dashboard/devices" || verification.username || verification.password) {
      this.pairing = null;
      throw new Error("设备授权地址无效，请联系支持");
    }
    return {
      userCode: data.userCode,
      verificationUri: data.verificationUri,
      expiresIn: data.expiresIn,
    };
  }
  async pollPairing() {
    if (!this.pairing) throw new Error("请先发起设备连接");
    const data = await this.request(
      "desktop/poll",
      { deviceCode: this.pairing.deviceCode, verifier: this.pairing.verifier },
      { authenticated: false },
    );
    if (data.status === "authorized") {
      await this.store.write(data.accessToken);
      this.pairing = null;
      return { status: data.status, deviceId: data.deviceId };
    }
    return data;
  }
  account() {
    return this.request("desktop/account");
  }
  generate({ kind, prompt, requestKey, references }) {
    if (!requestKey)
      throw new Error(
        "Persist a unique requestKey with the local task before submitting",
      );
    return this.request("desktop/ai", { kind, prompt, requestKey, references });
  }
  job(id) {
    return this.request("desktop/jobs/" + encodeURIComponent(id));
  }
  async disconnect() {
    await this.store.clear();
    this.pairing = null;
  }
}
