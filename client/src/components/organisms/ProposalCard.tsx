import styled from 'styled-components';
import type { WriteProposal } from '@chronicles/sam';
import { PillButton } from '../atoms/PillButton.js';

/*
 * The Approve card: a write the assistant proposed (a win, a meal, an entry), shown under its reply
 * with what will be saved and where. Nothing is written until Approve is tapped — the app writes it
 * then (hooks/useProposalWrite.ts); Dismiss leaves it. The outcome goes back to the assistant with
 * the next message. The look is the /log review's (ChatLogReview): plain rows in the reply, a quiet
 * line and the pills at the foot.
 */

export type ProposalStatus =
  | { state: 'pending' }
  | { state: 'saving' }
  | { state: 'saved'; entryId: number; topic: string }
  | { state: 'failed'; message: string }
  | { state: 'dismissed' };

const Card = styled.div`
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-secondary);
`;

const Where = styled.span`
  font-size: 12px;
  color: var(--text-muted);
`;

const Preview = styled.p`
  margin: 0;
  color: var(--text-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
`;

const Foot = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  & > span { font-size: 12px; color: var(--text-muted); }
  & > span[data-error] { color: var(--color-danger); }
`;

const Actions = styled.div`
  display: flex;
  gap: 8px;
  margin-left: auto;
`;

const LinkBtn = styled.button`
  font: inherit;
  font-size: 12px;
  color: var(--color-accent-link, var(--color-accent));
  background: none;
  border: none;
  padding: 0;
  margin-left: 6px;
  cursor: pointer;
  text-decoration: underline;
`;

const KIND_LABEL: Record<WriteProposal['kind'], string> = { meal: 'A meal', win: 'A win', entry: 'An entry' };

export function ProposalCard({ proposal, status, onApprove, onDismiss, onOpen, topicIsNew }: {
  proposal: WriteProposal;
  status: ProposalStatus;
  onApprove: () => void;
  onDismiss: () => void;
  onOpen?: (entryId: number) => void;
  /** The topic doesn't exist yet: Approve makes it */
  topicIsNew?: boolean;
}) {
  const busy = status.state === 'saving';
  const settled = status.state === 'saved' || status.state === 'dismissed';
  return (
    <Card role="group" aria-label={`Suggested to save: ${KIND_LABEL[proposal.kind].toLowerCase()} in ${proposal.topic}`}>
      <Where>{KIND_LABEL[proposal.kind]} for {proposal.topic}{topicIsNew ? ' (a new topic)' : ''}</Where>
      <Preview>{proposal.preview}</Preview>
      <Foot>
        {status.state === 'saved' ? (
          <span role="status">
            Saved to {status.topic}.
            {onOpen && <LinkBtn type="button" onClick={() => onOpen(status.entryId)}>Open</LinkBtn>}
          </span>
        ) : status.state === 'dismissed' ? (
          <span role="status">Not saved.</span>
        ) : status.state === 'failed' ? (
          <span role="alert" data-error="">{status.message}</span>
        ) : (
          <span>Nothing is saved until you approve.</span>
        )}
        {!settled && (
          <Actions>
            <PillButton type="button" $variant="neutral" disabled={busy} onClick={onDismiss} style={{ minWidth: 0 }}>Dismiss</PillButton>
            <PillButton type="button" disabled={busy} onClick={onApprove} style={{ minWidth: 0 }}>
              {busy ? 'Saving…' : status.state === 'failed' ? 'Try again' : 'Approve'}
            </PillButton>
          </Actions>
        )}
      </Foot>
    </Card>
  );
}
