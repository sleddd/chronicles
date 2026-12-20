import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import styled from 'styled-components';
import { ContentTemplate } from '../components/templates/ContentTemplate.js';
import { Spinner } from '../components/atoms/Spinner.js';
import { PillButton } from '../components/atoms/PillButton.js';
import { TopBarAction } from '../components/organisms/TopBarAction.js';
import { MaterialIcon } from '../components/atoms/MaterialIcon.js';
import { Icon } from '../components/atoms/core/Icon.jsx';
import { Section, SectionHead, SectionLabel, BoxText, DateTimeBox, DateTimeField } from '../components/molecules/fields/formKit.js';
import { SquareRow, Square, SquareLegend, SquareSwatch } from '../components/molecules/DaySquares.js';
import { tableColumnRules } from '../styles/columnRules.js';
import { useInitializeData } from '../hooks/useInitializeData.js';
import { useEncryptedSetting } from '../hooks/useEncryptedSetting.js';
import { useEntriesStore } from '../stores/entriesStore.js';
import { useUIStore } from '../stores/uiStore.js';
import { doses as dosesApi } from '../services/api.js';
import { stripHtml } from '../utils/stripHtml.js';
import { entryFields, entryCreatedDay, symptomNamesOf, inventoryFromEntries } from '../utils/healthEntries.js';
import { toDateStr } from '../utils/dateUtils.js';
import { addDays } from '../utils/healthReport.js';
import { collectHealthChanges, medChangesOf } from '../utils/healthChanges.js';
import { buildDoctorReport, drDay, plural, one, withAppleHealthDays, type DoctorReport, type DrSymptom, type DrMedication, type DrDose, type DrDay, type DoseCell } from '../utils/doctorReport.js';
import { appleHealthDays } from '../utils/appleHealthDays.js';

/* Health → Reports → Report for your doctor: a summary of the time since the
   last visit to show on screen or print — coverage, what was recorded, a
   symptom table and grid, flares and what symptoms stopped, medications with
   doses taken and missed, what changed, the person's own reason for the visit
   and questions, and the daily log. Built in the browser; nothing is sent.
   The last visit, reason and questions are kept in the sealed setting
   `doctorReport`. Print draws the sheet into #print-sheet (see GlobalStyle). */

interface DoctorReportPrefs { lastVisit?: string; reason?: string; questions?: string }
const NO_PREFS: DoctorReportPrefs = {};

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/* ── Layout ── */

/** A spinner centred in the page ($page) or in the sheet's place */
const Loading = styled.div<{ $page?: boolean }>`
  display: flex;
  align-items: center;
  justify-content: center;
  ${p => (p.$page ? 'flex: 1;' : 'padding: 40px;')}
`;

const Page = styled.div`
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
`;

const Inner = styled.div`
  width: 100%;
  max-width: 1000px;
  margin: 0 auto;
  padding: 0 24px 64px;
  @media (max-width: 768px) { padding: 0 16px 48px; }
`;

const Head = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px 24px;
  padding: 53px 0 24px;
`;

const TitleRow = styled.div`
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
`;

const Back = styled.button`
  display: inline-flex;
  padding: 4px;
  border: none;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
  &:hover { color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 4px; }
`;

const Title = styled.h1.attrs({ className: 'view-title' })`
  margin: 0;
  font-family: var(--font-display);
  font-size: 44px;
  font-weight: 200;
  line-height: 1;
  color: var(--text-primary);
  @media (max-width: 480px) { font-size: 34px; }
`;

/* The set-up above the sheet: never printed */
const Setup = styled.div`
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 22px 26px;
  margin-bottom: 28px;
  background: var(--bg-panel);
  border-radius: 12px;
  html[data-theme='light'] & { box-shadow: 0 0 0 1px var(--edge-card); }
  @media (max-width: 480px) { padding: 18px 16px; }
`;

const SetupNote = styled.p`
  margin: 0;
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-muted);
`;

const Dates = styled(DateTimeBox)`
  max-width: 420px;
`;

/* ── The sheet (on screen and on paper) ── */

const Sheet = styled.article`
  display: flex;
  flex-direction: column;
  gap: 26px;
  padding: 32px 36px;
  background: var(--bg-panel);
  border-radius: 12px;
  font-family: var(--font-sans);
  color: var(--text-primary);
  html[data-theme='light'] & { box-shadow: 0 0 0 1px var(--edge-card); }
  @media (max-width: 600px) { padding: 22px 16px; }
  @media print {
    padding: 0;
    background: none;
    border-radius: 0;
    box-shadow: none;
    section { break-inside: avoid; }
  }
`;

const SheetHead = styled.header`
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--border-default);
  h2 { margin: 0; font-family: var(--font-display); font-size: 30px; font-weight: 300; }
  p { margin: 0; font-size: 14px; color: var(--text-muted); }
  b { font-weight: 500; color: var(--text-secondary); }
`;

const Block = styled.section`
  display: flex;
  flex-direction: column;
  gap: 12px;
  h3 {
    margin: 0;
    font-family: var(--font-label);
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--text-muted);
  }
  p { margin: 0; font-size: 15px; line-height: 1.55; color: var(--text-secondary); white-space: pre-wrap; }
`;

const List = styled.ul`
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 15px;
  line-height: 1.5;
  color: var(--text-secondary);
`;

const TableWrap = styled.div`
  overflow-x: auto;
`;

const Table = styled.table`
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
  th, td { padding: 9px 10px; text-align: left; vertical-align: top; }
  th { font-weight: 500; font-size: 12px; color: var(--text-muted); border-bottom: 1px solid var(--border-default); }
  td { color: var(--text-secondary); border-bottom: 1px solid var(--border-subtle); }
  tr:last-child td { border-bottom: none; }
  td.num, th.num { text-align: right; white-space: nowrap; }
  th:first-child, td:first-child { padding-left: 0; }
  ${tableColumnRules}
`;

const Grid = styled.div`
  display: grid;
  grid-template-columns: 150px minmax(0, 1fr);
  gap: 4px 14px;
  align-items: center;
  font-size: 13px;
  color: var(--text-secondary);
  & > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ends { display: flex; justify-content: space-between; font-size: 12px; color: var(--text-muted); }
  @media (max-width: 560px) { grid-template-columns: 100px minmax(0, 1fr); }
`;

const LogDay = styled.div`
  display: grid;
  grid-template-columns: 70px minmax(0, 1fr);
  gap: 14px;
  padding: 8px 0;
  border-top: 1px solid var(--border-subtle);
  font-size: 14px;
  line-height: 1.5;
  b { font-weight: 500; color: var(--text-primary); }
  div { display: flex; flex-direction: column; gap: 2px; color: var(--text-secondary); }
`;

const Foot = styled.p`
  margin: 0;
  padding-top: 16px;
  border-top: 1px solid var(--border-subtle);
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-muted);
`;

const SEVERITY_COLOR = { mild: 'var(--mood-4)', moderate: 'var(--chart-amber)', severe: 'var(--mood-1)', unrated: 'var(--text-hint)', none: 'var(--border-subtle)', unlogged: 'transparent' } as const;
const SEVERITY_KEY = { mild: 'Mild', moderate: 'Moderate', severe: 'Severe', unrated: 'No severity given', none: 'Logged, none' } as const;
const DOSE_COLOR: Record<DoseCell, string> = { all: 'var(--color-accent)', some: 'var(--color-accent-subtle)', none: 'var(--border-default)', off: 'transparent' };

const longDate = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/* ── The sheet ── */

function ReportSheet({ report, from, to, name, reason, questions }: {
  report: DoctorReport; from: string; to: string; name: string; reason: string; questions: string[];
}) {
  const r = report;
  const first = r.columns[0] ?? '';
  const last = r.columns[r.columns.length - 1] ?? '';
  return (
    <Sheet aria-label="Report for your doctor">
      <SheetHead>
        <h2>Health summary{name ? ` · ${name}` : ''}</h2>
        <p>{longDate(from)} – {longDate(to)}</p>
        <p>Logged <b>{r.logged} of {r.days.length}</b> {plural(r.days.length, 'day', 'days')} · <b>{r.symptomEntries}</b> symptom {plural(r.symptomEntries, 'entry', 'entries')}</p>
      </SheetHead>

      {reason && <Block><h3>Reason for visit</h3><p>{reason}</p></Block>}

      <Block>
        <h3>What was recorded</h3>
        {r.findings.length ? <List>{r.findings.map((f, i) => <li key={i}>{f}</li>)}</List> : <p>Nothing was logged in this period.</p>}
      </Block>

      {r.symptoms.length > 0 && (
        <Block>
          <h3>Symptoms</h3>
          <TableWrap>
            <Table>
              <thead><tr><th>Symptom</th><th className="num">Days</th><th className="num">Average</th><th className="num">Worst</th><th className="num">Flare days</th></tr></thead>
              <tbody>
                {r.symptoms.map(s => (
                  <tr key={s.name}>
                    <td>{s.name}</td>
                    <td className="num">{s.days} of {r.days.length}</td>
                    <td className="num">{s.average === null ? '—' : `${one(s.average)}/10`}</td>
                    <td className="num">{s.worst === null || s.worstDay === null ? '—' : `${s.worst}/10 · ${drDay(s.worstDay)}`}</td>
                    <td className="num">{s.flareDays || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </TableWrap>
          <Grid aria-label={`Symptoms by ${r.unit}`}>
            <span />
            <span className="ends"><span>{first}</span><span>{last}</span></span>
            {r.symptoms.map(s => (
              <SymRow key={s.name} name={s.name} colors={s.cells.map(c => SEVERITY_COLOR[c])} />
            ))}
          </Grid>
          <SquareLegend>
            {(['mild', 'moderate', 'severe', 'unrated', 'none'] as const).map(b => (
              <span key={b}><SquareSwatch $c={SEVERITY_COLOR[b]} />{SEVERITY_KEY[b]}</span>
            ))}
            <span>Blank: nothing logged</span>
            <span>Each square is a {r.unit}</span>
          </SquareLegend>
        </Block>
      )}

      {r.flares.length > 0 && (
        <Block>
          <h3>Flares</h3>
          <TableWrap>
            <Table>
              <thead><tr><th>Day</th><th>Symptom</th><th className="num">Severity</th><th>Recovery</th><th>What helped</th></tr></thead>
              <tbody>
                {r.flares.map((f, i) => (
                  <tr key={`${f.day}-${i}`}>
                    <td>{drDay(f.day)}</td><td>{f.symptom}</td><td className="num">{f.severity ? `${f.severity}/10` : '—'}</td>
                    <td>{f.recovery || '—'}</td><td>{f.helped || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </TableWrap>
        </Block>
      )}

      {r.impacts.length > 0 && (
        <Block>
          <h3>What symptoms stopped</h3>
          <List>{r.impacts.map((x, i) => <li key={`${x.day}-${i}`}>{drDay(x.day)} · {x.symptom}: {x.impact}</li>)}</List>
        </Block>
      )}

      {r.medications.length > 0 && (
        <Block>
          <h3>Medications</h3>
          <TableWrap>
            <Table>
              <thead><tr><th>Medication</th><th className="num">Taken</th><th className="num">Skipped</th><th className="num">Not marked</th><th className="num">Taken %</th></tr></thead>
              <tbody>
                {/* Two medications can share a name (an old one stopped, a new one started) */}
                {r.medications.map((m, i) => (
                  <tr key={`${m.name}-${i}`}>
                    <td>{m.name}{m.dosage ? ` · ${m.dosage}` : ''}{m.asNeeded ? ' · as needed' : ''}</td>
                    {m.adherence ? (
                      <>
                        <td className="num">{m.adherence.taken} of {m.adherence.due}</td>
                        <td className="num">{m.adherence.skipped}</td>
                        <td className="num">{m.adherence.missed}</td>
                        <td className="num">{m.adherence.percent}%</td>
                      </>
                    ) : (
                      <td className="num" colSpan={4}>{m.takes ? `${m.takes} ${plural(m.takes, 'time', 'times')} on ${m.takeDays} ${plural(m.takeDays, 'day', 'days')}` : '—'}</td>
                    )}
                  </tr>
                ))}
              </tbody>
            </Table>
          </TableWrap>
          <Grid aria-label={`Doses by ${r.unit}`}>
            <span />
            <span className="ends"><span>{first}</span><span>{last}</span></span>
            {r.medications.map((m, i) => (
              <SymRow key={`${m.name}-${i}`} name={m.name} colors={m.cells.map(c => DOSE_COLOR[c])} />
            ))}
          </Grid>
          <SquareLegend>
            <span><SquareSwatch $c={DOSE_COLOR.all} />All taken</span>
            <span><SquareSwatch $c={DOSE_COLOR.some} />Some taken</span>
            <span><SquareSwatch $c={DOSE_COLOR.none} />None marked taken</span>
          </SquareLegend>
        </Block>
      )}

      {r.changes.length > 0 && (
        <Block>
          <h3>Changes this period</h3>
          <List>{r.changes.map((c, i) => <li key={`${c.date}-${i}`}>{drDay(c.date)} · {c.text}</li>)}</List>
        </Block>
      )}

      {questions.length > 0 && (
        <Block>
          <h3>For discussion</h3>
          <List>{questions.map((q, i) => <li key={i}>{q}</li>)}</List>
        </Block>
      )}

      {r.log.length > 0 && (
        <Block>
          <h3>Daily log</h3>
          <div>
            {r.log.map(d => (
              <LogDay key={d.day}>
                <b>{drDay(d.day)}</b>
                <div>{d.lines.map((l, i) => <span key={i}>{l}</span>)}</div>
              </LogDay>
            ))}
          </div>
        </Block>
      )}

      <Foot>
        These are recorded observations, not evidence of a cause. Days with nothing logged are unknown, not symptom-free.
        “Not marked” doses weren’t ticked as taken or skipped. Made with Chronicles.
      </Foot>
    </Sheet>
  );
}

function SymRow({ name, colors }: { name: string; colors: string[] }) {
  return (
    <>
      <span title={name}>{name}</span>
      <SquareRow role="img" aria-label={name}>{colors.map((c, i) => <Square key={i} $c={c} />)}</SquareRow>
    </>
  );
}

/* ── View ── */

export function DoctorReportView() {
  const { isReady, isLoading } = useInitializeData();
  const navigate = useNavigate();
  const entries = useEntriesStore(s => s.decryptedEntries);
  const allTopics = useEntriesStore(s => s.allTopics);
  const displayName = useUIStore(s => s.displayName);
  const [prefs, savePrefs, prefsLoaded] = useEncryptedSetting<DoctorReportPrefs>('doctorReport', NO_PREFS);
  // The clock, moved on each minute: a dose falls due (and the day ends) while the page is open
  const [clock, setClock] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setClock(new Date()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  const today = toDateStr(clock);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState(today);
  const [reason, setReason] = useState('');
  const [questions, setQuestions] = useState('');
  const [doses, setDoses] = useState<DrDose[] | null>(null);
  const [dosesFailed, setDosesFailed] = useState(false);
  const [printing, setPrinting] = useState(false);

  // Start from what was kept: since the last visit, else the last 30 days
  useEffect(() => {
    if (!prefsLoaded) return;
    setFrom(f => f || prefs.lastVisit || addDays(today, -29));
    setReason(r => r || prefs.reason || '');
    setQuestions(q => q || prefs.questions || '');
  }, [prefsLoaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const keep = (patch: DoctorReportPrefs) => {
    if (!prefsLoaded) return;
    const next = { ...prefs, ...patch };
    if (next.lastVisit === prefs.lastVisit && next.reason === prefs.reason && next.questions === prefs.questions) return;
    void savePrefs(next).catch(err => console.error('Couldn’t keep the report’s notes:', err));
  };

  useEffect(() => {
    if (!isReady) return;
    let cancelled = false;
    dosesApi.getAll()
      .then(({ logs }) => { if (!cancelled) setDoses(logs.map(l => ({ medicationPostId: l.medicationPostId, date: l.date, scheduledTime: l.scheduledTime, status: l.status, asNeeded: l.asNeeded }))); })
      // Left out of the report (and said so) rather than every dose counted as missed
      .catch(() => { if (!cancelled) { setDoses([]); setDosesFailed(true); } });
    return () => { cancelled = true; };
  }, [isReady]);

  // Print: draw the sheet into #print-sheet, print, then take it away
  useEffect(() => {
    if (!printing) return;
    const html = document.documentElement;
    html.classList.add('print-sheet-open');
    const done = () => { html.classList.remove('print-sheet-open'); setPrinting(false); };
    window.addEventListener('afterprint', done, { once: true });
    const t = window.setTimeout(() => window.print(), 50);
    return () => { window.clearTimeout(t); window.removeEventListener('afterprint', done); html.classList.remove('print-sheet-open'); };
  }, [printing]);

  const range = useMemo(() => {
    const a = from || addDays(today, -29);
    const b = to || today;
    return a <= b ? { from: a, to: b } : { from: b, to: a };
  }, [from, to, today]);

  const report = useMemo(() => {
    if (!doses) return null;
    const idOf = (...names: string[]) => allTopics.find(t => names.includes(t.name.toLowerCase()))?.id;
    const symptomId = idOf('symptom', 'symptoms');
    const medId = idOf('medication');
    const symptoms: DrSymptom[] = [];
    const medications: DrMedication[] = [];
    const days: DrDay[] = [];
    for (const e of entries) {
      const meta = (e.metadata ?? {}) as Record<string, unknown>;
      const cf = entryFields(e);
      if (symptomId != null && meta._taxonomyId === symptomId) {
        for (const name of symptomNamesOf(e, stripHtml)) {
          symptoms.push({
            entryId: e.id, name, severity: Number(cf.severity) || null,
            day: str(cf.occurredDate) || entryCreatedDay(e), time: str(cf.occurredTime).slice(0, 5),
            notes: str(cf.notes), impact: str(cf.impact), flare: cf.flare === true,
            flareRecovery: str(cf.flareRecovery), flareHelped: str(cf.flareHelped),
          });
        }
      } else if (medId != null && meta._taxonomyId === medId) {
        medications.push({
          id: e.id,
          name: (str(cf.medicationName) || stripHtml(e.content)).trim().slice(0, 120) || 'Medication',
          dosage: str(cf.dosage),
          times: Array.isArray(cf.scheduleTimes) ? (cf.scheduleTimes as unknown[]).filter((t): t is string => typeof t === 'string') : [],
          asNeeded: cf.frequency === 'as_needed', weekly: cf.frequency === 'weekly',
          isActive: cf.isActive !== false, createdDay: entryCreatedDay(e), changes: medChangesOf(cf),
        });
      } else if (meta._widgetType === 'wellness-checkin' && typeof cf.date === 'string') {
        days.push({ date: cf.date, sleepHours: Number(cf.sleepHours) || undefined, mood: Number(cf.moodScore) || undefined, period: cf.periodToday === true });
      }
    }
    const changes = collectHealthChanges(entries, allTopics, range, stripHtml).filter(c => c.source === 'other');
    // Days with a daily-inventory answer: counted as logged the way Health → Reports counts them
    const { inventory } = inventoryFromEntries(entries, { meals: idOf('meals'), exercise: idOf('exercise') }, range, stripHtml);
    const answeredDays = inventory.filter(d => d.score !== null).map(d => d.date);
    return buildDoctorReport({
      from: range.from, to: range.to, today, nowMinutes: clock.getHours() * 60 + clock.getMinutes(),
      symptoms, medications, doses, days: withAppleHealthDays(days, appleHealthDays(entries)), changes, dosesLoaded: !dosesFailed, answeredDays,
    });
  }, [doses, dosesFailed, entries, allTopics, range, today, clock]);

  const questionList = questions.split('\n').map(q => q.trim()).filter(Boolean);

  if (isLoading || !isReady) return (<ContentTemplate><Loading $page><Spinner size={40} /></Loading></ContentTemplate>);

  const sheet = report && (
    <ReportSheet report={report} from={report.from} to={report.to}
      name={displayName} reason={reason.trim()} questions={questionList} />
  );

  return (
    <ContentTemplate>
      <Page>
        <Inner>
          <Head>
            <TitleRow>
              <Back type="button" aria-label="Back to Reports" onClick={() => navigate('/health/reporting')}>
                <Icon name="chevron-left" size={22} strokeWidth={2} />
              </Back>
              <Title>Report for your doctor</Title>
            </TitleRow>
            <TopBarAction>
              <PillButton type="button" $variant="solid" disabled={!report} onClick={() => setPrinting(true)}>
                <MaterialIcon $size={16} aria-hidden="true">print</MaterialIcon>Print or save as PDF
              </PillButton>
            </TopBarAction>
          </Head>

          <Setup aria-label="Set up the report">
            <Section aria-label="Period">
              <SectionHead><SectionLabel>Since your last visit</SectionLabel></SectionHead>
              <Dates>
                <DateTimeField type="date" value={from} aria-label="From (your last visit)"
                  onChange={e => setFrom(e.target.value)} onBlur={() => keep({ lastVisit: from })} />
                <DateTimeField type="date" value={to} aria-label="To" onChange={e => setTo(e.target.value)} />
              </Dates>
            </Section>
            <Section>
              <SectionHead><SectionLabel as="label" htmlFor="dr-reason">Reason for visit</SectionLabel></SectionHead>
              <BoxText id="dr-reason" value={reason} placeholder="What you want to talk about"
                onChange={e => setReason(e.target.value)} onBlur={() => keep({ reason })} />
            </Section>
            <Section>
              <SectionHead><SectionLabel as="label" htmlFor="dr-questions">Questions</SectionLabel></SectionHead>
              <BoxText id="dr-questions" value={questions} placeholder="One a line, e.g. Could the new medication explain the headaches?"
                onChange={e => setQuestions(e.target.value)} onBlur={() => keep({ questions })} />
            </Section>
            <SetupNote>
              Your last visit, reason and questions are kept, encrypted, for next time. The report is built on this device
              and isn’t sent anywhere. Check it before you share it.
            </SetupNote>
          </Setup>

          {sheet ?? <Loading><Spinner size={32} /></Loading>}

          {printing && sheet && createPortal(<div id="print-sheet">{sheet}</div>, document.body)}
        </Inner>
      </Page>
    </ContentTemplate>
  );
}
