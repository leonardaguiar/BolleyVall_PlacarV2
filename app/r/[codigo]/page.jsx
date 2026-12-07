'use client';

// F-005: link curto da sala. Troca o código pelo link longo (/s/<id>#<token>)
// e abre a sala com o mesmo papel. Os erros usam o visual da tela de erro da sala.
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';

const INVALID_MESSAGE = 'Link inválido ou expirado.';
const UNAVAILABLE_MESSAGE = 'Não foi possível carregar a sala.';

function blockedMessage(retryAfterSeconds) {
  const minutes = Math.max(1, Math.ceil(Number(retryAfterSeconds) / 60) || 1);
  return `Muitas tentativas com links inválidos. Tente novamente em ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}.`;
}

async function resolveCode(code) {
  let response;
  let data = {};
  try {
    response = await fetch('/api/short-links', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
      cache: 'no-store'
    });
    data = await response.json().catch(() => ({}));
  } catch {
    return { error: UNAVAILABLE_MESSAGE };
  }
  if (response.ok && data.id && data.accessToken) return { data };
  if (response.status === 429) return { error: blockedMessage(data.retryAfterSeconds) };
  if (response.status === 404 || response.status === 400) return { error: INVALID_MESSAGE };
  return { error: UNAVAILABLE_MESSAGE };
}

export default function ShortLinkPage() {
  const { codigo } = useParams();
  const [error, setError] = useState('');
  // Trava contra o efeito duplo do modo de desenvolvimento: um único pedido por abertura,
  // senão cada abertura de código inválido contaria dois erros.
  const requestedRef = useRef(false);

  useEffect(() => {
    if (requestedRef.current) return;
    requestedRef.current = true;
    const code = typeof codigo === 'string' ? decodeURIComponent(codigo) : '';
    resolveCode(code).then(({ data, error: message }) => {
      if (message) { setError(message); return; }
      // replace: o /r/CODIGO sai do histórico do navegador
      location.replace(`/s/${data.id}#${encodeURIComponent(data.accessToken)}`);
    });
  }, [codigo]);

  return <main className="shared-page">
    <header className="shared-header"><div><small>BOLLEYVALL · SALA COMPARTILHADA</small><h1>Placar e sorteio</h1></div></header>
    <section className={`shared-card${error ? ' shared-error' : ''}`} role={error ? 'alert' : 'status'}>
      {error || 'Abrindo sala…'}
    </section>
    {error && <div className="shared-error-actions">
      <a className="shared-back-button" href="/">Voltar ao placar</a>
    </div>}
  </main>;
}
