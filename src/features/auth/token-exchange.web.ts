// Versão web: o Google exige client_secret para clientes que não são apps móveis, e a página
// precisa de COOP same-origin (SQLite no navegador), o que quebra o popup de login. Por isso
// no PC quem troca e renova tokens é o serviço local (pc/server.mjs); aqui só pedimos a ele.

export async function exchangeCodeForTokens(_params: {
  clientId: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
}): Promise<{ accessToken: string; refreshToken?: string; expiresAt: number; idToken?: string }> {
  throw new Error('No PC o login é feito pelo serviço local (/auth/start).');
}

export async function refreshAccessToken(_refreshToken: string) {
  const res = await fetch('/auth/token', { method: 'POST', credentials: 'same-origin' });
  const body = (await res.json().catch(() => ({}))) as {
    accessToken?: string;
    expiresAt?: number;
    error?: string;
  };
  if (!res.ok || !body.accessToken || !body.expiresAt) {
    // "no refresh token"/"revoked" fazem a sessão local ser limpa (erro terminal em session.ts)
    const detail = body.error ?? `HTTP ${res.status}`;
    throw new Error(
      res.status === 401 ? `Refresh failed: token has been expired or revoked (${detail})` : `Refresh failed: ${detail}`,
    );
  }
  return { accessToken: body.accessToken, expiresAt: body.expiresAt };
}

let signOutPromise: Promise<void> | null = null;

export async function revokeToken(_token: string) {
  // signOut() chama isto para o refresh e para o access token; o serviço revoga os dois de uma vez.
  signOutPromise ??= fetch('/auth/signout', { method: 'POST', credentials: 'same-origin' })
    .then(() => undefined)
    .finally(() => {
      signOutPromise = null;
    });
  await signOutPromise;
}

export async function fetchUserProfile(accessToken: string) {
  const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error('Failed to fetch user profile');
  return res.json() as Promise<{
    sub: string;
    email: string;
    name?: string;
    picture?: string;
  }>;
}
