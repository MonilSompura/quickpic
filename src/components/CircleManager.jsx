import React, { useState } from 'react';
import { Plus, ShieldCheck, UserPlus } from 'lucide-react';
import { createCircle, joinCircleByCode, leaveSoleMemberCircle } from '../utils/firebaseService';
import { Button, Card } from './ui';

/**
 * CircleManager — the single-circle create/join surface.
 *
 * The app operates on the user's first (earliest-created) circle and has no
 * multi-circle switching UI (Requirement 15.4). This component therefore has
 * three states:
 *
 * - `circle` null: prompt the user to create or join one (Requirement 15.5).
 * - `circle` present and the user its only member: a minimal card with just the
 *   join form. Joining another circle succeeds first, then the user leaves this
 *   one, which becomes an empty tombstone.
 * - `circle` present with a partner: nothing. The invite code is reachable from
 *   the profile menu and the Latest tab's no-partner state.
 *
 * Circle operations go straight through the Firebase_Service functions
 * `createCircle`/`joinCircleByCode` (Requirement 15.1) — there is no `/api/...`
 * backend. Only canonical fields are read (`circle.inviteCode`, never a raw
 * Firestore field like `invite_code`) (Requirement 3.1).
 *
 * On a failed create/join the error is surfaced and the entered values are
 * preserved, so a bad invite code or a denied write leaves the form and view
 * intact (Requirement 15.6). The realtime `subscribeCircles` listener (owned by
 * `useCircle` in the shell) delivers a newly created/joined circle, which
 * re-renders this component into its sole-member or empty state.
 *
 * @param {{ uid: string }|null} props.user the authenticated user
 * @param {Object|null} props.circle the user's canonical circle, or null
 */
export default function CircleManager({ user, circle = null }) {
  const [inviteCodeInput, setInviteCodeInput] = useState('');
  const [newCircleName, setNewCircleName] = useState('');
  const [isJoining, setIsJoining] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState(null);

  const uid = user ? user.uid : null;

  // A sole member may join another circle; doing so leaves this one.
  const isSoleMember = Boolean(
    circle &&
      uid &&
      Array.isArray(circle.memberIds) &&
      circle.memberIds.length === 1 &&
      circle.memberIds[0] === uid
  );

  const handleJoinCircle = async (e) => {
    e.preventDefault();
    const code = inviteCodeInput.trim();
    if (!code || !uid) return;
    // The circle to leave once the join succeeds: only a sole-member circle, and
    // never the circle being joined (entering your own code is a no-op).
    const leaveCircleId =
      isSoleMember && circle.id !== code.toUpperCase() ? circle.id : null;
    setIsJoining(true);
    setError(null);

    try {
      // Join first, so a bad code leaves the user in their current circle.
      await joinCircleByCode(code, uid);
    } catch (err) {
      // Surface the failure and PRESERVE the entered code and current view
      // (Requirement 15.6) — do not clear the input on error.
      setError(err instanceof Error ? err.message : String(err));
      setIsJoining(false);
      return;
    }

    if (leaveCircleId) {
      try {
        await leaveSoleMemberCircle(leaveCircleId);
      } catch (err) {
        // The join stands. Keep the code so a retry re-joins (a permitted
        // no-op) and runs the leave again.
        setError(err instanceof Error ? err.message : String(err));
        setIsJoining(false);
        return;
      }
    }

    // Success: the realtime listener delivers the joined circle, which
    // re-renders this component into the "connected" state. Clear the input.
    setInviteCodeInput('');
    setIsJoining(false);
  };

  const joinForm = (
    <form onSubmit={handleJoinCircle} className="space-y-2">
      <h4 className="text-xs font-semibold text-ink-300 uppercase tracking-wider">Join a Circle</h4>
      <div className="flex flex-col sm:flex-row gap-2">
        <input
          type="text"
          placeholder="Enter 6-char Invite Code..."
          value={inviteCodeInput}
          onChange={(e) => setInviteCodeInput(e.target.value.toUpperCase())}
          className="flex-1 bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white uppercase tracking-widest placeholder:normal-case font-mono"
          maxLength={6}
        />
        <Button
          type="submit"
          variant="primary"
          size="lg"
          fullWidth="mobile"
          loading={isJoining}
          disabled={!isJoining && (!inviteCodeInput.trim() || !uid)}
        >
          {isJoining ? 'Joining...' : 'Join'}
        </Button>
      </div>
    </form>
  );

  const handleCreateCircle = async (e) => {
    e.preventDefault();
    const name = newCircleName.trim();
    if (!name || !uid) return;
    setIsCreating(true);
    setError(null);

    try {
      await createCircle(name, uid);
      // Success: the realtime listener delivers the new circle. Clear the input.
      setNewCircleName('');
    } catch (err) {
      // Surface the failure and PRESERVE the entered name (Requirement 15.6).
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsCreating(false);
    }
  };

  const errorNotice = error && (
    <div className="p-2.5 rounded-xl text-xs font-medium bg-red-500/20 text-red-300 border border-red-500/30">
      {error}
    </div>
  );

  if (circle) {
    // A full circle has nothing to manage here.
    if (!isSoleMember) return null;
    return (
      <Card padding={null} className="w-full max-w-md mx-auto p-5 space-y-4">
        <h3 className="text-sm font-bold text-ink-100">Join your partner’s circle</h3>
        {errorNotice}
        <div className="space-y-2">
          {joinForm}
          <p className="text-xs text-ink-400">Joining another circle leaves this one.</p>
        </div>
      </Card>
    );
  }

  return (
    <Card padding={null} className="w-full max-w-md mx-auto p-5 space-y-6">
      {/* Header */}
      <div className="flex items-center space-x-2 pb-2 border-b border-white/10">
        <ShieldCheck className="text-brand-500" size={20} />
        <div>
          <h3 className="text-sm font-bold text-ink-100">Private Circle</h3>
          <p className="text-xs text-ink-400">Invite-only private widget sharing. Zero public feeds.</p>
        </div>
      </div>

      {/* Error Notice */}
      {errorNotice}

      {/* No circle yet: prompt to create or join one (Requirement 15.5). */}
      <div className="space-y-6">
        <div className="flex items-center space-x-2 text-ink-300">
          <UserPlus size={16} className="text-brand-400" />
          <p className="text-xs">You&apos;re not in a circle yet. Create one or join with an invite code.</p>
        </div>

        {/* Join Circle with Invite Code */}
        {joinForm}

        {/* Create New Circle */}
        <form onSubmit={handleCreateCircle} className="space-y-2">
          <h4 className="text-xs font-semibold text-ink-300 uppercase tracking-wider">Create New Private Circle</h4>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              placeholder="Circle Name (e.g. Family Circle)..."
              value={newCircleName}
              onChange={(e) => setNewCircleName(e.target.value)}
              className="flex-1 bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white placeholder-ink-400"
            />
            {/* Neutral rather than a second filled accent button. "Join" above is
                the filled action; a solid coral-pink "Create" sitting next to it
                read as destructive, since coral-pink is this app's error tone. */}
            <Button
              type="submit"
              variant="secondary"
              size="lg"
              fullWidth="mobile"
              loading={isCreating}
              disabled={!isCreating && (!newCircleName.trim() || !uid)}
              icon={<Plus />}
            >
              {isCreating ? 'Creating...' : 'Create'}
            </Button>
          </div>
        </form>
      </div>
    </Card>
  );
}
