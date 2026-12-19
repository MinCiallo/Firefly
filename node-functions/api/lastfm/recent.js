// 「最近在听」数据接口：直接读取 Spotify Web API
// 返回结构与 Last.fm 的 user.getRecentTracks 保持一致，前端无需大改
// 依赖 Pages 环境变量：SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET / SPOTIFY_REFRESH_TOKEN

const TOKEN_ENDPOINT = "https://accounts.spotify.com/api/token";
const API_BASE = "https://api.spotify.com/v1";
const MAX_TRACKS = 11; // 1 首正在播放 + 10 首最近播放

let tokenCache = { accessToken: "", expiresAt: 0 };

async function getAccessToken(env) {
	if (tokenCache.accessToken && Date.now() < tokenCache.expiresAt) {
		return tokenCache.accessToken;
	}
	const basic = Buffer.from(
		`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`,
	).toString("base64");
	const res = await fetch(TOKEN_ENDPOINT, {
		method: "POST",
		headers: {
			Authorization: `Basic ${basic}`,
			"Content-Type": "application/x-www-form-urlencoded",
		},
		body: new URLSearchParams({
			grant_type: "refresh_token",
			refresh_token: env.SPOTIFY_REFRESH_TOKEN,
		}),
	});
	if (!res.ok) {
		throw new Error(`token refresh failed: ${res.status}`);
	}
	const data = await res.json();
	tokenCache = {
		accessToken: data.access_token,
		expiresAt: Date.now() + Math.max(0, (data.expires_in || 3600) - 60) * 1000,
	};
	return tokenCache.accessToken;
}

// playedAt 为空表示正在播放：前端靠 date 字段是否存在来区分
function toTrack(track, playedAt) {
	const cover = track?.album?.images?.[0]?.url || "";
	const artists = (track?.artists || []).map((a) => a.name).filter(Boolean);
	return {
		name: track?.name || "",
		artist: { "#text": artists.join(", ") },
		album: { "#text": track?.album?.name || "" },
		image: cover ? [{ size: "extralarge", "#text": cover }] : [],
		albumArt: cover,
		url: track?.external_urls?.spotify || "",
		...(playedAt
			? { date: { uts: Math.floor(new Date(playedAt).getTime() / 1000) } }
			: {}),
	};
}

function json(body, status, cache) {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"content-type": "application/json; charset=UTF-8",
			"cache-control": cache ? "public, max-age=30" : "no-store",
		},
	});
}

export async function onRequestGet(context) {
	const env = context.env || {};
	const missing = [
		"SPOTIFY_CLIENT_ID",
		"SPOTIFY_CLIENT_SECRET",
		"SPOTIFY_REFRESH_TOKEN",
	].filter((key) => !env[key]);
	if (missing.length > 0) {
		return json({ error: `missing env: ${missing.join(", ")}` }, 500, false);
	}

	try {
		const token = await getAccessToken(env);
		const auth = { Authorization: `Bearer ${token}` };

		const [recentRes, currentRes] = await Promise.all([
			fetch(`${API_BASE}/me/player/recently-played?limit=10`, { headers: auth }),
			fetch(`${API_BASE}/me/player/currently-playing`, { headers: auth }),
		]);

		if (recentRes.status === 401) {
			tokenCache = { accessToken: "", expiresAt: 0 };
		}
		if (!recentRes.ok) {
			return json({ error: `spotify recent failed: ${recentRes.status}` }, 502, false);
		}

		const recentData = await recentRes.json();
		const items = recentData.items || [];

		let currentTrack = null;
		if (currentRes.ok) {
			const current = await currentRes.json().catch(() => null);
			if (current?.item) currentTrack = current.item;
		}

		const tracks = [];
		if (currentTrack) {
			tracks.push(toTrack(currentTrack));
		}
		for (const item of items) {
			if (tracks.length >= MAX_TRACKS) break;
			// 正在播放的曲目可能同时出现在最近播放里，跳过避免重复
			if (currentTrack && item.track?.id === currentTrack.id) continue;
			tracks.push(toTrack(item.track, item.played_at));
		}

		return json({ recenttracks: { track: tracks } }, 200, true);
	} catch (err) {
		return json({ error: String(err?.message || err) }, 502, false);
	}
}
