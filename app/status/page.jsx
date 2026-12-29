import { connection } from 'next/server';
import { readKeepAliveRuns } from '../../lib/server/keep-alive-runs';
import { formatConsultedAt, summarizeKeepAliveRuns } from '../../lib/server/keep-alive-status.mjs';

export const metadata = {
  title: 'Banco ativo — BolleyVall Placar',
  robots: { index: false, follow: false }
};

const DATABASE_DOWN = {
  situation: 'down',
  title: 'Banco não responde',
  message: 'Não foi possível consultar o banco agora. Tente de novo em alguns minutos. Se continuar, verifique o painel do Supabase.',
  lastRun: '',
  days: []
};

function SituationCard({ situation, title, message, lastRun }) {
  return (
    <section className={`status-card status-${situation}`}>
      <h2 className="status-situation">{title}</h2>
      <p>{message}</p>
      {/* Sem registros, a mensagem e a última execução são a mesma frase: aparece uma vez só. */}
      {lastRun && lastRun !== message && <p className="status-last-run">{lastRun}</p>}
    </section>
  );
}

function DayCard({ date, isToday, note, count, times, missing }) {
  return (
    <section className="status-card">
      <div className="status-day-top">
        <h2 className="status-day-title">{isToday ? `HOJE · ${date}` : date}</h2>
        <span>{count}</span>
      </div>
      {note && <p className="status-dim">{note}</p>}
      <p>{times.length > 0 ? times.join(' · ') : 'Nenhum registro'}</p>
      {missing.length > 0 && <p className="status-day-missing">{`Faltou: ${missing.join(', ')}`}</p>}
    </section>
  );
}

// F-037: página só de leitura com as execuções da rotina que mantém o banco ativo (F-036).
export default async function StatusPage() {
  // Fora de try/catch: o Next usa esta chamada para não montar a página (nem consultar o banco) na build.
  await connection();

  const result = await readKeepAliveRuns();
  // O "agora" é o momento da consulta: com um resultado guardado, a hora da abertura acusaria faltas inexistentes.
  const summary = result.ok
    ? summarizeKeepAliveRuns({ runs: result.runs, now: result.consultedAt })
    : DATABASE_DOWN;

  return (
    <main className="status-page">
      <div className="status-column">
        <h1>Banco ativo</h1>
        <SituationCard {...summary} />
        <p className="status-dim">{formatConsultedAt(result.consultedAt)}<br />Horários de Brasília</p>
        {summary.days.map(day => <DayCard key={day.date} {...day} />)}
      </div>
    </main>
  );
}
