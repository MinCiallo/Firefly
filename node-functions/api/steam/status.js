// Steam 在线状态接口
// 使用公开的资料 XML（无需 API key），返回在线状态与正在进行的游戏
// 注意：Steam 域名在国内被墙，能否取到数据取决于函数运行节点的网络

const CACHE_TTL = 60 * 1000;
const REQUEST_TIMEOUT = 8000;
const PROFILE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const USER_AGENT =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const cache = new Map();

function textOf(xml, tag) {
	const match = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
	if (!match) return "";
	const cdata = match[1].match(/<!\[CDATA\[([\s\S]*?)\]\]>/);
	return (cdata ? cdata[1] : match[1]).trim();
}

function buildProfileUrl(profileId) {
	// 17 位数字视为 SteamID64，其余按自定义 vanity 名称处理
	const path = /^\d{17}$/.test(profileId) ? "profiles" : "id";
	return `https://steamcommunity.com/${path}/${profileId}/`;
}

function stripTags(html) {
	return html
		.replace(/<[^>]+>/g, " ")
		.replace(/&amp;/g, "&")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/\s+/g, " ")
		.trim();
}

// Steam 的 XML 接口已不再返回 in-game-info，游戏信息只出现在资料页 HTML 里
function gameFromHtml(html) {
	if (!html) return "";
	const block = html.match(/class="profile_in_game_name"[^>]*>([\s\S]*?)<\/div>/);
	if (!block) return "";
	// 未在游戏时该区块存在但内容为空
	return stripTags(block[1]);
}

function toStatus(xml, html) {
	const onlineState = textOf(xml, "onlineState").toLowerCase();
	const stateMessage = textOf(xml, "stateMessage");
	const inGameBlock = xml.match(/<in-game-info>([\s\S]*?)<\/in-game-info>/)?.[1] || "";
	const game = gameFromHtml(html) || textOf(inGameBlock, "gameName");

	let state = "offline";
	if (onlineState === "online") {
		if (game) {
			state = "game";
		} else {
			const message = stateMessage.toLowerCase();
			if (message.includes("away")) state = "away";
			else if (message.includes("snooze")) state = "snooze";
			else if (message.includes("busy")) state = "busy";
			else if (message.includes("trade")) state = "trade";
			else if (message.includes("play")) state = "play";
			else state = "online";
		}
	}

	const htmlName = html.match(/class="actual_persona_name"[^>]*>([\s\S]*?)<\/span>/);

	return {
		name: textOf(xml, "steamID") || (htmlName ? stripTags(htmlName[1]) : ""),
		state,
		game,
		message: stateMessage,
		privacy: textOf(xml, "privacyState"),
	};
}

function json(body, status, cacheable) {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"content-type": "application/json; charset=UTF-8",
			"cache-control": cacheable ? "public, max-age=60" : "no-store",
		},
	});
}

export async function onRequestGet(context) {
	const params = new URL(context.request.url).searchParams;

	// 临时探测：确认函数所在节点是否有外网、Steam 是否可达
	if (params.has("probe")) {
		const targets = [
			"https://www.baidu.com",
			"https://steamcommunity.com/id/MinCiallo/",
		];
		const results = await Promise.all(
			targets.map(async (target) => {
				try {
					const res = await fetch(target, {
						headers: { "user-agent": USER_AGENT },
						signal: AbortSignal.timeout(REQUEST_TIMEOUT),
					});
					return { target, status: res.status };
				} catch (e) {
					return {
						target,
						error: e?.message || String(e),
						cause: e?.cause?.code || String(e?.cause || ""),
					};
				}
			}),
		);
		return json({ probe: results }, 200, false);
	}

	const id = params.get("id")?.trim() || "";
	if (!PROFILE_ID_PATTERN.test(id)) {
		return json({ error: "invalid profile id" }, 400, false);
	}

	const cached = cache.get(id);
	if (cached && Date.now() - cached.at < CACHE_TTL) {
		return json(cached.data, 200, true);
	}

	try {
		const base = buildProfileUrl(id);
		const headers = {
			"user-agent": USER_AGENT,
			"accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
		};

		// XML 提供在线状态，HTML 提供正在进行的游戏，两边并行拉取
		const [xmlRes, htmlRes] = await Promise.all([
			fetch(`${base}?xml=1`, {
				headers,
				signal: AbortSignal.timeout(REQUEST_TIMEOUT),
			}),
			fetch(base, {
				headers,
				signal: AbortSignal.timeout(REQUEST_TIMEOUT),
			}).catch(() => null),
		]);

		if (!xmlRes.ok) {
			return json({ error: `steam responded ${xmlRes.status}` }, 502, false);
		}

		const xml = await xmlRes.text();
		const html = htmlRes && htmlRes.ok ? await htmlRes.text() : "";
		const status = toStatus(xml, html);
		if (!status.name) {
			return json({ error: "profile not found or unavailable" }, 502, false);
		}

		cache.set(id, { at: Date.now(), data: status });
		return json(status, 200, true);
	} catch (err) {
		return json({ error: String(err?.message || err) }, 502, false);
	}
}
