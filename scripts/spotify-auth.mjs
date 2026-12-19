// 一次性获取 Spotify refresh_token 的本地脚本
//
// 用法：
//   1. 在项目根目录的 .spotify-credentials.json 里填入 clientId / clientSecret
//      （该文件已加入 .git/info/exclude，不会入库）
//   2. 执行 node scripts/spotify-auth.mjs
//   3. 浏览器授权后，结果会写入 .spotify-env.txt，复制三行到 EdgeOne 环境变量
//
// 前提：Spotify Developer Dashboard → 你的应用 → Redirect URIs 中加入
//   http://127.0.0.1:8888/callback
// 并在 User Management 里把自己的 Spotify 账号加为可授权用户。
//
// 重要：应用设置里不要开启 Refresh Token Rotation，
// 否则每次刷新都会换新 token，EdgeOne 环境变量里的旧值会失效。

import http from "node:http";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const PORT = 8888;
const REDIRECT_URI = `http://127.0.0.1:${PORT}/callback`;
const SCOPES = ["user-read-recently-played", "user-read-currently-playing"].join(" ");
const TOKEN_ENDPOINT = "https://accounts.spotify.com/api/token";
const CREDENTIAL_FILE = ".spotify-credentials.json";
const OUTPUT_FILE = ".spotify-env.txt";

// 优先读环境变量，否则读项目根目录的凭据文件
let clientId = process.env.SPOTIFY_CLIENT_ID;
let clientSecret = process.env.SPOTIFY_CLIENT_SECRET;

if ((!clientId || !clientSecret) && existsSync(CREDENTIAL_FILE)) {
	try {
		const conf = JSON.parse(readFileSync(CREDENTIAL_FILE, "utf8"));
		clientId = clientId || conf.clientId;
		clientSecret = clientSecret || conf.clientSecret;
	} catch (e) {
		console.error(`读取 ${CREDENTIAL_FILE} 失败：${e.message}`);
	}
}

if (!clientId || !clientSecret) {
	console.error(
		`缺少凭据。请填写项目根目录的 ${CREDENTIAL_FILE}，或设置 SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET 环境变量。`,
	);
	process.exit(1);
}

const state = crypto.randomBytes(16).toString("hex");
const authorizeUrl = new URL("https://accounts.spotify.com/authorize");
authorizeUrl.searchParams.set("client_id", clientId);
authorizeUrl.searchParams.set("response_type", "code");
authorizeUrl.searchParams.set("redirect_uri", REDIRECT_URI);
authorizeUrl.searchParams.set("scope", SCOPES);
authorizeUrl.searchParams.set("state", state);

function openBrowser(target) {
	// Windows 下不能走 cmd /c start：URL 里的 & 会被 cmd 当作命令分隔符截断
	const cmd =
		process.platform === "win32"
			? ["rundll32", ["url.dll,FileProtocolHandler", target]]
			: process.platform === "darwin"
				? ["open", [target]]
				: ["xdg-open", [target]];
	try {
		spawn(cmd[0], cmd[1], { detached: true, stdio: "ignore" }).unref();
	} catch {
		// 打不开就让用户手动点链接
	}
}

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, REDIRECT_URI);
	if (url.pathname !== "/callback") {
		res.writeHead(404).end("Not found");
		return;
	}

	const reply = (status, text) => {
		res.writeHead(status, { "Content-Type": "text/html; charset=UTF-8" });
		res.end(`<meta charset="utf-8"><body style="font-family:sans-serif;padding:40px">${text}</body>`);
	};

	const err = url.searchParams.get("error");
	if (err) {
		reply(400, `授权失败：${err}`);
		server.close();
		return;
	}
	if (url.searchParams.get("state") !== state) {
		reply(400, "state 校验失败，请重新运行脚本。");
		server.close();
		return;
	}

	const code = url.searchParams.get("code");
	if (!code) {
		reply(400, "回调里没有 code。");
		server.close();
		return;
	}

	try {
		const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
		const tokenRes = await fetch(TOKEN_ENDPOINT, {
			method: "POST",
			headers: {
				Authorization: `Basic ${basic}`,
				"Content-Type": "application/x-www-form-urlencoded",
			},
			body: new URLSearchParams({
				grant_type: "authorization_code",
				code,
				redirect_uri: REDIRECT_URI,
			}),
		});
		const data = await tokenRes.json();

		if (!tokenRes.ok) {
			reply(500, `换取 token 失败：${JSON.stringify(data)}`);
			console.error("换取 token 失败：", data);
			server.close();
			return;
		}

		reply(200, "授权成功，可以关闭这个页面回到终端了。");

		// 写入本地文件而不是打印到终端，避免凭据进入日志/对话记录
		const envText = [
			`SPOTIFY_CLIENT_ID=${clientId}`,
			`SPOTIFY_CLIENT_SECRET=${clientSecret}`,
			`SPOTIFY_REFRESH_TOKEN=${data.refresh_token}`,
			"",
		].join("\n");
		writeFileSync(OUTPUT_FILE, envText, "utf8");

		console.log(`\n已写入 ${OUTPUT_FILE}（已加入 .git/info/exclude，不会入库）：`);
		console.log(`  SPOTIFY_CLIENT_ID     = ${clientId.slice(0, 4)}***`);
		console.log("  SPOTIFY_CLIENT_SECRET = ***");
		console.log(`  SPOTIFY_REFRESH_TOKEN = ${String(data.refresh_token).slice(0, 4)}***`);
		console.log("\n把该文件里的三行复制到 EdgeOne Pages 环境变量即可。");
	} catch (e) {
		reply(500, "请求异常，详见终端输出。");
		console.error(e);
	} finally {
		server.close();
	}
});

server.listen(PORT, "127.0.0.1", () => {
	console.log("等待浏览器授权...");
	console.log("如果浏览器没有自动打开，请手动访问：\n");
	console.log(authorizeUrl.toString());
	console.log("");
	openBrowser(authorizeUrl.toString());
});
