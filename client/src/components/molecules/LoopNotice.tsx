import styled from 'styled-components';
import { MaterialIcon } from '../atoms/MaterialIcon.js';
import { PillButton } from '../atoms/PillButton.js';
import { LOOP_NOTICE } from '../../utils/chatLoop.js';

/* The AI chat's interruption when someone seems stuck asking for the same answer (utils/chatLoop):
   the card that explains intermittent reinforcement, and the row that stands in for the covered reply.
   Props only. */

const Card = styled.aside`
  align-self: stretch;
  display: flex;
  gap: 10px;
  padding: 14px 16px;
  background: var(--bg-panel, var(--bg-sunken));
  border: 1px solid var(--border-card);
  border-radius: 10px;
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.55;
  color: var(--text-secondary);
  h3 {
    margin: 0;
    font-family: var(--font-sans);
    font-size: 15px;
    font-weight: 600;
    color: var(--text-primary);
  }
  h4 {
    margin: 16px 0 0;
    font-family: var(--font-sans);
    font-size: 13px;
    font-weight: 600;
    color: var(--text-primary);
  }
  p { margin: 8px 0 0; }
  ul { margin: 6px 0 0; padding-left: 18px; }
  li + li { margin-top: 6px; }
  strong { font-weight: 600; color: var(--text-primary); }
`;

const CardIcon = styled(MaterialIcon)`
  flex-shrink: 0;
  margin-top: 1px;
  color: var(--text-muted);
`;

function Points({ items }: { items: readonly { name: string; text: string }[] }) {
  return <ul>{items.map(item => <li key={item.name}><strong>{item.name}</strong> {item.text}</li>)}</ul>;
}

export function LoopNotice() {
  return (
    <Card role="note" aria-label={LOOP_NOTICE.title} data-loop-notice="">
      <CardIcon $size={20} aria-hidden="true">repeat</CardIcon>
      <div>
        <h3>{LOOP_NOTICE.title}</h3>
        <p>{LOOP_NOTICE.intro}</p>
        <p>{LOOP_NOTICE.dynamicLead}</p>
        <Points items={LOOP_NOTICE.dynamic} />
        <p style={{ marginTop: 16 }}>{LOOP_NOTICE.stepsLead}</p>
        {LOOP_NOTICE.steps.map((step, i) => (
          <section key={step.title}>
            <h4>{i + 1}. {step.title}</h4>
            <Points items={step.items} />
          </section>
        ))}
      </div>
    </Card>
  );
}

const Row = styled.div`
  align-self: stretch;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
`;

interface CoveredReplyProps {
  onShow: () => void;
  onBreak: () => void;
}

/** In place of a reply that is waiting: nothing of it shows until they ask */
export function CoveredReply({ onShow, onBreak }: CoveredReplyProps) {
  return (
    <Row role="group" aria-label="The reply is waiting">
      <PillButton type="button" $variant="neutral" onClick={onShow}>Show the reply</PillButton>
      <PillButton type="button" onClick={onBreak}>Take a break</PillButton>
    </Row>
  );
}
