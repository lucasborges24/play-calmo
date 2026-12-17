// No PC o refresh token fica no serviço local (pc/server.mjs), nunca no navegador.
// Este módulo só informa se o serviço tem uma credencial guardada; o valor devolvido é um
// marcador que token-exchange.web.ts entende como "peça ao serviço local".

export const LOCAL_SERVER_REFRESH_TOKEN = 'play-calmo-local-server';

export async function saveRefreshToken(_token: string): Promise<void> {}

export async function getRefreshToken(): Promise<string | null> {
  const response = await fetch('/auth/status', { credentials: 'same-origin' });
  if (!response.ok) {
    return null;
  }
  const body = (await response.json()) as { authenticated?: boolean };
  return body.authenticated ? LOCAL_SERVER_REFRESH_TOKEN : null;
}

export async function deleteRefreshToken(): Promise<void> {}
