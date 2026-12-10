import { useState, useMemo } from 'react';
import allQuestions from '../data/questions.json';
import { pickDistinct, distinctCount } from '../engine/truefalse.js';

// Kártyás gyakorló az igaz-hamis kérdésekből. Kérdésenként a böngészőben (localStorage) tároljuk,
// hányszor találta el a felhasználó, és hányszor egymás után. Egy kártya akkor „megtanult”, ha
// LEARNED_STREAK-szer egymás után eltalálta; egy hibás válasz nullázza a sorozatot.
const STORAGE_KEY = 'oprezh-flashcards-v1';
const LEARNED_STREAK = 3;
const MIN_SIZE = 10;
const MAX_SIZE = 15;

function loadStats() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
  } catch {
    return {};
  }
}

function saveStats(stats) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stats));
  } catch {
    /* localStorage nem elérhető */
  }
}

const isLearned = (s) => (s?.streak ?? 0) >= LEARNED_STREAK;

// Súlyozott véletlen sorrend: a kevésbé ismert kártyák nagyobb eséllyel kerülnek előre,
// a megtanultak ritkábban (de nem soha). Efraimidis–Spirakis-kulcs: random^(1/súly).
function weight(s) {
  if (isLearned(s)) return 1;
  return 2 + 2 * (LEARNED_STREAK - (s?.streak ?? 0));
}

function weightedOrder(list, stats) {
  return list
    .map((q) => ({ q, k: Math.random() ** (1 / weight(stats[q.id])) }))
    .sort((a, b) => b.k - a.k)
    .map((x) => x.q);
}

function topicList() {
  const map = new Map();
  for (const q of allQuestions) map.set(q.topic, q.topicLabel);
  return [...map.entries()].map(([key, label]) => ({ key, label }));
}

const pct = (n, d) => (d ? Math.round((n / d) * 100) : 0);

export default function Flashcards() {
  const topics = useMemo(topicList, []);
  const [stats, setStats] = useState(loadStats);
  const [topic, setTopic] = useState(null); // null = az összes
  const [size, setSize] = useState(12);
  const [onlyNew, setOnlyNew] = useState(false); // csak a még nem megtanult kártyák
  const [session, setSession] = useState(null); // {cards, answers: [], done}

  const progress = useMemo(() => {
    const byTopic = {};
    let learned = 0;
    for (const q of allQuestions) {
      const t = (byTopic[q.topic] ??= { learned: 0, total: 0 });
      t.total++;
      if (isLearned(stats[q.id])) {
        t.learned++;
        learned++;
      }
    }
    return { learned, total: allQuestions.length, byTopic };
  }, [stats]);

  const record = (q, val) => {
    const ok = val === q.answer;
    setStats((prev) => {
      const s = prev[q.id] ?? { hits: 0, misses: 0, streak: 0 };
      const next = {
        ...prev,
        [q.id]: {
          hits: s.hits + (ok ? 1 : 0),
          misses: s.misses + (ok ? 0 : 1),
          streak: ok ? s.streak + 1 : 0,
        },
      };
      saveStats(next);
      return next;
    });
  };

  // A választott témakör kártyái; „csak nem megtanult” módban a megtanultak nélkül.
  const pool = allQuestions.filter(
    (q) => (!topic || q.topic === topic) && (!onlyNew || !isLearned(stats[q.id])),
  );
  // Ennyi kártya adható fel ismétlés nélkül (egy változatcsoportból egy).
  const available = distinctCount(pool);

  const start = () => {
    if (!available) return;
    // Ha kevesebb kártya maradt, mint a beállított méret, a szakasz csak annyiból áll.
    const cards = pickDistinct(weightedOrder(pool, stats), size);
    setSession({ cards, answers: [], done: false });
  };

  const answer = (val) => {
    const q = session.cards[session.answers.length];
    record(q, val);
    const answers = [...session.answers, val];
    setSession({ ...session, answers, done: answers.length === session.cards.length });
  };

  const reset = () => {
    if (!window.confirm('Biztosan törlöd az összes kártya eredményét?')) return;
    saveStats({});
    setStats({});
  };

  if (!session) {
    const overall = pct(progress.learned, progress.total);
    return (
      <div className="panel">
        <h1>Kártyák</h1>
        <p className="muted">
          Igaz-hamis kérdések {MIN_SIZE}–{MAX_SIZE} kártyás szakaszokban. A válaszokat a szakasz végén
          látod. Egy kártya akkor számít megtanultnak, ha {LEARNED_STREAK}-szor egymás után eltalálod;
          egy hibás válasz nullázza a sorozatot. A kevésbé ismert kártyák gyakrabban jönnek.
        </p>
        <div className="fc-progress">
          <div className="fc-progress-head">
            <strong>Előrehaladás: {overall}%</strong>
            <span className="muted">
              {progress.learned} / {progress.total} kártya megtanulva
            </span>
          </div>
          <div className="fc-bar">
            <div className="fc-bar-fill" style={{ width: `${overall}%` }} />
          </div>
        </div>
        <div className="setup">
          <div className="setup-topics">
            <div className="muted" style={{ marginBottom: 6 }}>
              Témakör:
            </div>
            <div className="chips">
              <button className={`chip ${topic === null ? 'on' : ''}`} onClick={() => setTopic(null)}>
                Összes · {progress.learned}/{progress.total} · {overall}%
              </button>
              {topics.map((t) => {
                const p = progress.byTopic[t.key];
                return (
                  <button
                    key={t.key}
                    className={`chip ${topic === t.key ? 'on' : ''}`}
                    onClick={() => setTopic(t.key)}
                  >
                    {t.label} · {p.learned}/{p.total} · {pct(p.learned, p.total)}%
                  </button>
                );
              })}
            </div>
          </div>
          <div className="setup-row">
            <label htmlFor="fc-size">Kártyák egy szakaszban</label>
            <input
              id="fc-size"
              type="range"
              min={MIN_SIZE}
              max={MAX_SIZE}
              value={size}
              onChange={(e) => setSize(Number(e.target.value))}
            />
            <strong>{size}</strong>
          </div>
          <div className="setup-row">
            <label className="fc-only-new">
              <input type="checkbox" checked={onlyNew} onChange={(e) => setOnlyNew(e.target.checked)} />
              Csak a még nem megtanult kártyák
            </label>
            {onlyNew && (
              <span className="muted">
                {available
                  ? `${pool.length} kártya van hátra${available < size ? `, a szakasz ${available} kártyás lesz` : ''}.`
                  : 'Ebben a témakörben már minden kártyát megtanultál.'}
              </span>
            )}
          </div>
          <div className="setup-row">
            <button className="primary big" onClick={start} disabled={!available}>
              Szakasz indítása
            </button>
            <button className="tf clear" onClick={reset}>
              Eredmények törlése
            </button>
          </div>
        </div>
      </div>
    );
  }

  const { cards, answers, done } = session;

  if (done) {
    const hits = cards.filter((q, i) => answers[i] === q.answer).length;
    // Az összesítő a hibás kártyákkal kezd; a sorszám a kártya szakaszbeli helye marad.
    const order = cards
      .map((q, i) => ({ q, i, ok: answers[i] === q.answer }))
      .sort((a, b) => a.ok - b.ok || a.i - b.i);
    const actions = (
      <div className="setup-row">
        <button className="primary big" onClick={start} disabled={!available}>
          Következő szakasz
        </button>
        <button className="tf clear" onClick={() => setSession(null)}>
          Vissza a kártyákhoz
        </button>
      </div>
    );
    return (
      <div className="panel">
        <h1>Szakasz vége</h1>
        {actions}
        <div className={`result-banner ${pct(hits, cards.length) >= 60 ? 'pass' : 'fail'}`}>
          <div className="result-score">
            {hits} / {cards.length} eltalálva ({pct(hits, cards.length)}%)
          </div>
        </div>
        <div className="review">
          {order.map(({ q, i, ok }) => {
            const s = stats[q.id];
            return (
              <div key={q.id} className={`review-item ${ok ? 'ok' : 'bad'}`}>
                <div className="review-head">
                  <span className="review-num">{i + 1}.</span>
                  <span className="review-topic">{q.topicLabel}</span>
                  <span className="review-verdict">{ok ? 'eltalálva' : 'hibás'}</span>
                </div>
                <div className="review-statement">{q.statement}</div>
                <div className="review-answer">
                  Helyes válasz: <strong>{q.answer ? 'IGAZ' : 'HAMIS'}</strong> · a te válaszod:{' '}
                  {answers[i] ? 'IGAZ' : 'HAMIS'}
                </div>
                {q.explanation && q.explanation !== '-' && (
                  <div className="review-expl">Indoklás: {q.explanation}</div>
                )}
                <div className="muted fc-card-stat">
                  Eddig {s?.hits ?? 0}× eltalálva · sorozat: {Math.min(s?.streak ?? 0, LEARNED_STREAK)}/
                  {LEARNED_STREAK}
                  {isLearned(s) && ' · megtanulva'}
                </div>
              </div>
            );
          })}
        </div>
        {actions}
      </div>
    );
  }

  const idx = answers.length;
  const q = cards[idx];
  return (
    <div className="panel">
      <div className="quiz-bar">
        <div>
          Kártya: {idx + 1} / {cards.length}
        </div>
        <button className="tf clear" onClick={() => setSession(null)}>
          Szakasz megszakítása
        </button>
      </div>
      <div className="fc-bar">
        <div className="fc-bar-fill" style={{ width: `${pct(idx, cards.length)}%` }} />
      </div>
      <div className="fc-card" key={q.id}>
        <div className="review-topic">{q.topicLabel}</div>
        <div className="fc-statement">{q.statement}</div>
        <div className="tf-buttons fc-buttons">
          <button className="tf" onClick={() => answer(true)}>
            IGAZ
          </button>
          <button className="tf" onClick={() => answer(false)}>
            HAMIS
          </button>
        </div>
      </div>
    </div>
  );
}
