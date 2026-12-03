"use strict";
// Chạy CLI đã cài với provider giả trên loopback, không gọi dịch vụ AI hay dùng tài khoản thật.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { resolveProgram } = require("../ctl/policy");
const { noToolsCodexArgs } = require("../ctl/runner");

test("Codex CLI thật chấp nhận cờ phó, bỏ config/rules và không cung cấp tool đọc file", { timeout: 25000 }, async (t) => {
  let cli;
  try { cli = resolveProgram("codex"); } catch { t.skip("Máy chưa cài Codex CLI"); return; }
  const parent = path.join(__dirname, "../.ua/tmp");
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, "codex-cli-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const home = path.join(root, "home"), cwd = path.join(root, "empty");
  fs.mkdirSync(home); fs.mkdirSync(cwd);
  // Cấu hình sai có chủ ý: --ignore-user-config phải bỏ qua, auth vẫn lấy từ CODEX_HOME.
  fs.writeFileSync(path.join(home, "config.toml"), "INVALID = [");
  fs.writeFileSync(path.join(home, "auth.json"), JSON.stringify({ OPENAI_API_KEY: "fixture-only-no-real-key" }));
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (b) => { body += b; });
    req.on("end", () => {
      requests.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const response = { id: "resp_fixture", object: "response", status: "completed", output: [
        { id: "msg_fixture", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "fixture-ok", annotations: [] }] },
      ], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
      for (const event of [{ type: "response.created", response: { ...response, status: "in_progress", output: [] } },
        { type: "response.output_item.added", output_index: 0, item: response.output[0] },
        { type: "response.output_item.done", output_index: 0, item: response.output[0] },
        { type: "response.completed", response }]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      res.end();
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  const argv = noToolsCodexArgs([...cli, "exec", "--json", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--model", "gpt-5", "{prompt}"]);
  for (const flag of ["--json", "--ephemeral", "--skip-git-repo-check", "--sandbox"]) assert.equal(argv.filter((a) => a === flag).length, 1, flag);
  argv[argv.indexOf("{prompt}")] = "Trả lời fixture-ok, không dùng công cụ.";
  // Chỉ test mới dùng provider giả; helper của sản phẩm vẫn không có đường mạng mới.
  argv.splice(argv.indexOf("exec") + 1, 0, "-c", 'model_provider="fixture"', "-c", 'model_providers.fixture.name="fixture"',
    "-c", `model_providers.fixture.base_url="http://127.0.0.1:${port}/v1"`, "-c", 'model_providers.fixture.wire_api="responses"',
    "-c", "model_providers.fixture.requires_openai_auth=true");
  let output = "";
  const env = { CODEX_HOME: home, HOME: home, USERPROFILE: home, TMP: root, TEMP: root,
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR };
  const child = spawn(argv[0], argv.slice(1), { cwd, env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => child.kill());
  const timer = setTimeout(() => child.kill(), 20000);
  t.after(() => clearTimeout(timer));
  child.stdout.on("data", (b) => { output += b; }); child.stderr.on("data", (b) => { output += b; });
  const code = await new Promise((ok, no) => { child.once("error", no); child.once("close", ok); });
  assert.equal(code, 0, output);
  assert.match(output, /fixture-ok/);
  assert.ok(requests.length >= 1, output);
  assert.equal(requests[0].auth, "Bearer fixture-only-no-real-key");
  const tools = requests.flatMap((r) => r.body.tools || []);
  // CLI 0.163.0 luôn khai báo request_user_input (chỉ Plan); tool này không đọc file/chạy lệnh.
  // Cấm mọi tool khác, kể cả tên mới xuất hiện sau khi nâng CLI.
  const unsafe = tools.filter((x) => x.type !== "function" || x.name !== "request_user_input");
  assert.deepEqual(unsafe.map((x) => x.name || x.type), [], "Các tool còn bật: " + unsafe.map((x) => x.name || x.type).join(", "));
});
