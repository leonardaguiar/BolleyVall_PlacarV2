import {
  authorizeSessionAccess,
  getSession,
  SessionNotFoundError,
  SessionNotActiveError,
  SessionRevisionConflictError,
  SessionControlRequiredError,
  updateSession
} from '../../../../lib/server/sessions.js';
import { getShareOrigin } from '../../../../lib/server/share-origin.js';
import { getControlState } from '../../../../lib/server/control-lease.js';

export const runtime = 'nodejs';

function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store' }
  });
}

function bearerToken(request) {
  const match = /^Bearer ([A-Za-z0-9_-]{40,50})$/.exec(request.headers.get('authorization') || '');
  return match?.[1] || null;
}

async function authorize(request, id) {
  const token = bearerToken(request);
  if (!token) return null;
  try {
    return await authorizeSessionAccess(id, token);
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

export async function GET(request, context) {
  const { id } = await context.params;
  try {
    const access = await authorize(request, id);
    if (!access) return json({ error: 'Acesso inválido ou expirado.' }, 401);

    const includeLastMatchBefore = access.role === 'organizer'
      && new URL(request.url).searchParams.get('includeMatchBefore') === '1';
    const session = await getSession(id, { includeLastMatchBefore });
    if (!session) return json({ error: 'Sala não encontrada.' }, 404);
    const control = await getControlState({ id, accessId: access.id, deviceId: request.headers.get('x-device-id') || '' });
    // F-029: o plano vai inteiro também ao visualizador, inclusive os níveis dos jogadores, porque a prévia
    // dos próximos times do Modelo 2 usa os níveis e precisa sair igual em todos os aparelhos. Nenhuma tela
    // do visualizador (placar da sala e resumo do Sortear) mostra os níveis.
    return json({ ...session, role: access.role, control, shareOrigin: getShareOrigin(request) });
  } catch (error) {
    if (error?.code === 'DATABASE_URL_MISSING') {
      return json({ error: 'Banco de dados não configurado no servidor.' }, 503);
    }
    console.error('Falha ao carregar sala:', error?.code || 'erro interno');
    return json({ error: 'Não foi possível carregar a sala.' }, 500);
  }
}

export async function PATCH(request, context) {
  const { id } = await context.params;
  try {
    const access = await authorize(request, id);
    if (!access) return json({ error: 'Acesso inválido ou expirado.' }, 401);
    if (access.role !== 'organizer') {
      return json({ error: 'Este acesso não pode alterar a sala.' }, 403);
    }

    let input;
    try {
      input = await request.json();
    } catch {
      return json({ error: 'Corpo JSON inválido.' }, 400);
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return json({ error: 'Informe os dados que serão atualizados.' }, 400);
    }
    if (Object.keys(input).some(key => !['expectedRevision', 'plan', 'state'].includes(key))) {
      return json({ error: 'A requisição contém campos não permitidos.' }, 400);
    }

    const session = await updateSession({
      id,
      expectedRevision: input.expectedRevision,
      plan: input.plan,
      state: input.state,
      actorAccessId: access.id,
      deviceId: request.headers.get('x-device-id') || ''
    });
    return json({ ...session, role: access.role });
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) {
      return json({ error: error.message }, 400);
    }
    if (error instanceof SessionNotFoundError) {
      return json({ error: error.message }, 404);
    }
    if (error instanceof SessionRevisionConflictError) {
      return json({ error: error.message, currentRevision: error.currentRevision }, 409);
    }
    if (error instanceof SessionNotActiveError) {
      return json({ error: error.message }, 409);
    }
    if (error instanceof SessionControlRequiredError) return json({ error: error.message }, 409);
    if (error?.code === 'DATABASE_URL_MISSING') {
      return json({ error: 'Banco de dados não configurado no servidor.' }, 503);
    }
    console.error('Falha ao atualizar sala:', error?.code || 'erro interno');
    return json({ error: 'Não foi possível atualizar a sala.' }, 500);
  }
}
