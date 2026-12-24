const SESSION_COOKIE = "__Host-kt_session";
const STATE_COOKIE = "__Host-kt_steam_state";

const SESSION_SECONDS = 7 * 24 * 60 * 60;
const STATE_SECONDS = 10 * 60;

const STEAM_OPENID = "https://steamcommunity.com/openid/login";
const OPENID_NS = "http://specs.openid.net/auth/2.0";
const CALLBACK_PATH = "/api/auth/steam/callback";

// JSON yanıtı
function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

// Güvenli çerez oluşturma
function cookie(name, value, maxAge) {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

// İstekten çerez okuma
function readCookie(request, name) {
  const header = request.headers.get("Cookie") || "";

  for (const part of header.split(";")) {
    const index = part.indexOf("=");

    if (index < 0) continue;

    if (part.slice(0, index).trim() === name) {
      return part.slice(index + 1).trim();
    }
  }

  return undefined;
}

// Rastgele güvenlik anahtarı
function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));

  return Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

// SHA-256
async function hashToken(token) {
  const bytes = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest("SHA-256", bytes);

  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

// Güvenli geri dönüş adresi
function safeReturnPath(value, origin) {
  try {
    if (!value || !value.startsWith("/") || value.startsWith("//")) {
      return "/";
    }

    const url = new URL(value, origin);

    if (url.origin !== origin) {
      return "/";
    }

    return url.pathname + url.search + url.hash;
  } catch {
    return "/";
  }
}

// Oturum oluştur
async function createSession(env, user) {
  const token = randomToken();
  const key = await hashToken(token);

  await env.SESSIONS.put(
    `session:${key}`,
    JSON.stringify({
      ...user,
      expiresAt: Date.now() + SESSION_SECONDS * 1000,
    }),
    {
      expirationTtl: SESSION_SECONDS,
    }
  );

  return token;
}

// Oturumu oku
async function readSession(env, token) {
  if (!token) return null;

  const key = await hashToken(token);

  const session = await env.SESSIONS.get(
    `session:${key}`,
    "json"
  );

  if (!session || session.expiresAt <= Date.now()) {
    await env.SESSIONS.delete(`session:${key}`);
    return null;
  }

  return {
    steamId: session.steamId,
    name: session.name,
    avatar: session.avatar,
  };
}

// Oturumu sil
async function deleteSession(env, token) {
  if (!token) return;

  const key = await hashToken(token);

  await env.SESSIONS.delete(`session:${key}`);
}

// Steam profil bilgilerini al
async function fetchSteamProfile(steamId, env) {
  const fallback = {
    steamId,
    name: "Steam Oyuncusu",
    avatar: "",
  };

  if (!env.STEAM_API_KEY) {
    return fallback;
  }

  try {
    const url = new URL(
      "https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/"
    );

    url.searchParams.set("key", env.STEAM_API_KEY);
    url.searchParams.set("steamids", steamId);

    const response = await fetch(url, {
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      return fallback;
    }

    const data = await response.json();
    const player = data.response?.players?.[0];

    if (!player) {
      return fallback;
    }

    return {
      steamId,
      name: player.personaname || fallback.name,
      avatar: player.avatarfull || player.avatarmedium || "",
    };
  } catch {
    return fallback;
  }
}

// Steam girişini başlat
async function startSteamLogin(request, env) {
  const url = new URL(request.url);
  const origin = url.origin;

  const state = randomToken();

  const returnPath = safeReturnPath(
    url.searchParams.get("return"),
    origin
  );

  // Geri dönüş adresini KV'de geçici sakla
  await env.SESSIONS.put(
    `state:${state}`,
    returnPath,
    {
      expirationTtl: STATE_SECONDS,
    }
  );

  // State callback adresine eklenir
  const callbackUrl =
    `${origin}${CALLBACK_PATH}?state=${encodeURIComponent(state)}`;

  const steamUrl = new URL(STEAM_OPENID);

  steamUrl.searchParams.set("openid.ns", OPENID_NS);
  steamUrl.searchParams.set("openid.mode", "checkid_setup");
  steamUrl.searchParams.set("openid.return_to", callbackUrl);
  steamUrl.searchParams.set("openid.realm", `${origin}/`);

  steamUrl.searchParams.set(
    "openid.identity",
    "http://specs.openid.net/auth/2.0/identifier_select"
  );

  steamUrl.searchParams.set(
    "openid.claimed_id",
    "http://specs.openid.net/auth/2.0/identifier_select"
  );

  const headers = new Headers();

  headers.set("Location", steamUrl.toString());
  headers.set("Cache-Control", "no-store");

  headers.append(
    "Set-Cookie",
    cookie(STATE_COOKIE, state, STATE_SECONDS)
  );

  return new Response(null, {
    status: 302,
    headers,
  });
}

// Steam OpenID yanıtını doğrula
async function verifySteamResponse(params, callbackUrl) {
  if (params.get("openid.ns") !== OPENID_NS) {
    return null;
  }

  if (params.get("openid.mode") !== "id_res") {
    return null;
  }

  if (params.get("openid.op_endpoint") !== STEAM_OPENID) {
    return null;
  }

  if (params.get("openid.return_to") !== callbackUrl) {
    return null;
  }

  const claimedId = params.get("openid.claimed_id") || "";
  const identity = params.get("openid.identity") || "";

  const match = claimedId.match(
    /^https:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/
  );

  if (!match || identity !== claimedId) {
    return null;
  }

  const signed = (params.get("openid.signed") || "").split(",");

  const required = [
    "op_endpoint",
    "claimed_id",
    "identity",
    "return_to",
    "response_nonce",
    "assoc_handle",
  ];

  if (!required.every((field) => signed.includes(field))) {
    return null;
  }

  const verification = new URLSearchParams(params);

  verification.set("openid.mode", "check_authentication");

  const response = await fetch(STEAM_OPENID, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: verification,
  });

  if (!response.ok) {
    return null;
  }

  const result = await response.text();

  if (!/is_valid:true/i.test(result)) {
    return null;
  }

  return match[1];
}

// Hata sayfası
function errorPage(message) {
  const headers = new Headers();

  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");

  headers.append(
    "Set-Cookie",
    cookie(STATE_COOKIE, "", 0)
  );

  return new Response(
    `<!doctype html>
    <html lang="tr">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <title>KINGTEAM - Giriş Hatası</title>
    </head>
    <body style="background:#090807;color:#fff;font-family:Arial;text-align:center;padding:50px 20px">
      <h2 style="color:#ffb51b">KINGTEAM</h2>
      <p>${message}</p>
      <a style="color:#ffb51b" href="/">Ana sayfaya dön</a>
    </body>
    </html>`,
    {
      status: 400,
      headers,
    }
  );
}

// Steam geri dönüş işlemi
async function steamCallback(request, env) {
  const url = new URL(request.url);

  const stateCookie = readCookie(request, STATE_COOKIE);
  const returnedState = url.searchParams.get("state");

  if (
    !stateCookie ||
    !returnedState ||
    returnedState !== stateCookie
  ) {
    return errorPage("Güvenlik doğrulaması başarısız.");
  }

  const returnPath = await env.SESSIONS.get(
    `state:${stateCookie}`
  );

  if (returnPath === null) {
    return errorPage("Giriş süresi dolmuş. Lütfen tekrar deneyin.");
  }

  // State tekrar kullanılamasın
  await env.SESSIONS.delete(`state:${stateCookie}`);

  if (url.searchParams.get("openid.mode") === "cancel") {
    return errorPage("Steam giriş işlemi iptal edildi.");
  }

  const callbackUrl =
    `${url.origin}${CALLBACK_PATH}?state=${encodeURIComponent(stateCookie)}`;

  let steamId;

  try {
    steamId = await verifySteamResponse(
      url.searchParams,
      callbackUrl
    );
  } catch {
    return errorPage("Steam doğrulama servisine ulaşılamadı.");
  }

  if (!steamId) {
    return errorPage("Steam hesabı doğrulanamadı.");
  }

  const user = await fetchSteamProfile(steamId, env);
  const token = await createSession(env, user);

  const destination = safeReturnPath(
    returnPath,
    url.origin
  );

  const headers = new Headers();

  headers.set("Location", destination);
  headers.set("Cache-Control", "no-store");

  headers.append(
    "Set-Cookie",
    cookie(SESSION_COOKIE, token, SESSION_SECONDS)
  );

  headers.append(
    "Set-Cookie",
    cookie(STATE_COOKIE, "", 0)
  );

  return new Response(null, {
    status: 302,
    headers,
  });
}

// Tüm istekleri yönet
async function handleRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

  // Steam giriş
  if (
    path === "/api/auth/steam" &&
    request.method === "GET"
  ) {
    return startSteamLogin(request, env);
  }

  // Steam callback
  if (
    path === CALLBACK_PATH &&
    request.method === "GET"
  ) {
    return steamCallback(request, env);
  }

  // Kullanıcı bilgileri
  if (
    path === "/api/me" &&
    request.method === "GET"
  ) {
    const token = readCookie(request, SESSION_COOKIE);

    const user = await readSession(env, token);

    return json(
      user
        ? {
            authenticated: true,
            steamLinked: true,
            ...user,
          }
        : {
            authenticated: false,
          }
    );
  }

  // Çıkış
  if (
    path === "/api/logout" &&
    (request.method === "GET" || request.method === "POST")
  ) {
    const token = readCookie(request, SESSION_COOKIE);

    await deleteSession(env, token);

    const headers = new Headers();

    headers.append(
      "Set-Cookie",
      cookie(SESSION_COOKIE, "", 0)
    );

    return json(
      { ok: true },
      200,
      headers
    );
  }

  // Diğer dosyaları Cloudflare Assets üzerinden sun
  return env.ASSETS.fetch(request);
}

// Cloudflare Worker giriş noktası
export default {
  async fetch(request, env) {
    try {
      return await handleRequest(request, env);
    } catch (error) {
      console.error("KINGTEAM Worker error:", error);

      return json(
        { error: "Sunucu hatası oluştu." },
        500
      );
    }
  },
};
