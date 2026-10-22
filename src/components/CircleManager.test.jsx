import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom';
import CircleManager from './CircleManager';

// CircleManager performs circle operations through the Firestore-only service
// layer (which imports `../firebase` and asserts build-time env). Mock the
// service so these tests exercise CircleManager's own wiring without a live
// Firebase project.
vi.mock('../utils/firebaseService', () => ({
  createCircle: vi.fn(),
  joinCircleByCode: vi.fn(),
  leaveSoleMemberCircle: vi.fn(),
}));

import { createCircle, joinCircleByCode, leaveSoleMemberCircle } from '../utils/firebaseService';

const user = { uid: 'user-1' };

/** A canonical Circle — invite code lives on `inviteCode`, never `invite_code`. */
function makeCircle(overrides = {}) {
  return {
    id: 'ABC123',
    name: 'Family Circle',
    inviteCode: 'ABC123',
    memberIds: ['user-1'],
    createdBy: 'user-1',
    createdAt: '2024-01-01T12:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('CircleManager with a circle (Requirement 15.4)', () => {
  /** Text of the connected-circle block, which no longer renders anywhere. */
  const CONNECTED_BLOCK = [
    /Private Circle/i,
    /Invite-only private widget sharing/i,
    /Your Circle/i,
    /Family Circle/,
    /Code:\s*ABC123/,
    /Share this code/i,
  ];

  it('renders nothing for a full two-person circle', () => {
    const { container } = render(
      <CircleManager user={user} circle={makeCircle({ memberIds: ['user-1', 'user-2'] })} />
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('shows a sole member only the join form, in a minimal card', () => {
    render(<CircleManager user={user} circle={makeCircle()} />);

    expect(screen.getByRole('heading', { name: 'Join your partner’s circle' })).toBeInTheDocument();
    expect(screen.getByText('Join a Circle')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Invite Code/i)).toBeInTheDocument();
    expect(screen.getByText('Joining another circle leaves this one.')).toBeInTheDocument();
    for (const text of CONNECTED_BLOCK) {
      expect(screen.queryByText(text)).not.toBeInTheDocument();
    }
    expect(screen.queryByTitle('Copy Invite Code')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Invite/i })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Circle Name/i)).not.toBeInTheDocument();
  });
});

describe('CircleManager create-or-join prompt (Requirement 15.5)', () => {
  it('prompts the user to create or join when they belong to no circle', () => {
    render(<CircleManager user={user} circle={null} />);

    expect(screen.getByText('Private Circle')).toBeInTheDocument();
    expect(screen.getByText(/Invite-only private widget sharing/i)).toBeInTheDocument();
    expect(screen.getByText(/not in a circle yet/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Invite Code/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Circle Name/i)).toBeInTheDocument();
  });
});

describe('CircleManager create (Requirement 15.1)', () => {
  it('creates a circle through the service with the entered name and uid', async () => {
    createCircle.mockResolvedValue(makeCircle());

    render(<CircleManager user={user} circle={null} />);
    fireEvent.change(screen.getByPlaceholderText(/Circle Name/i), {
      target: { value: 'My Circle' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Create/i }));

    await waitFor(() => expect(createCircle).toHaveBeenCalledWith('My Circle', 'user-1'));
  });
});

describe('CircleManager join errors preserve state (Requirement 15.6)', () => {
  it('joins a circle through the service with the entered code and uid', async () => {
    joinCircleByCode.mockResolvedValue(makeCircle());

    render(<CircleManager user={user} circle={null} />);
    fireEvent.change(screen.getByPlaceholderText(/Invite Code/i), {
      target: { value: 'abc123' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Join$/i }));

    await waitFor(() => expect(joinCircleByCode).toHaveBeenCalledWith('ABC123', 'user-1'));
  });

  it('surfaces the error and preserves the entered code on a failed join', async () => {
    joinCircleByCode.mockRejectedValue(new Error('Invalid invite code. Codes are 6 letters or numbers.'));

    render(<CircleManager user={user} circle={null} />);
    const input = screen.getByPlaceholderText(/Invite Code/i);
    fireEvent.change(input, { target: { value: 'ZZZZZZ' } });
    fireEvent.click(screen.getByRole('button', { name: /^Join$/i }));

    // Error is surfaced...
    expect(await screen.findByText(/Invalid invite code/i)).toBeInTheDocument();
    // ...and the entered code is preserved (input not cleared).
    expect(input).toHaveValue('ZZZZZZ');
  });

  it('surfaces the error and preserves the entered name on a failed create', async () => {
    createCircle.mockRejectedValue(new Error('Could not create a circle with a unique invite code'));

    render(<CircleManager user={user} circle={null} />);
    const input = screen.getByPlaceholderText(/Circle Name/i);
    fireEvent.change(input, { target: { value: 'My Circle' } });
    fireEvent.click(screen.getByRole('button', { name: /Create/i }));

    expect(await screen.findByText(/Could not create a circle/i)).toBeInTheDocument();
    expect(input).toHaveValue('My Circle');
  });
});

/**
 * Feature: snapit-bug-sweep, Property 9 (M7): A sole member can move to another circle
 * Validates: Requirements 1.14, 2.14
 *
 * Bug-condition exploration test: when the user is the only member of their
 * circle, the join-by-code form must be offered so they can join their
 * partner's circle. Expected to FAIL on the unfixed component (form hidden).
 */
describe('Property 9 (M7): sole member sees the join form', () => {
  it('renders the join form when circle.memberIds is [uid]', () => {
    render(<CircleManager user={user} circle={makeCircle({ memberIds: ['user-1'] })} />);

    expect(screen.getByPlaceholderText(/Invite Code/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Join$/i })).toBeInTheDocument();
  });
});

describe('CircleManager sole-member join leaves the previous circle (Requirement 2.14)', () => {
  const soleCircle = () => makeCircle({ id: 'XXXXXX', inviteCode: 'XXXXXX', memberIds: ['user-1'] });

  function submitCode(code) {
    fireEvent.change(screen.getByPlaceholderText(/Invite Code/i), { target: { value: code } });
    fireEvent.click(screen.getByRole('button', { name: /^Join$/i }));
  }

  it('tells the user that joining leaves this circle', () => {
    render(<CircleManager user={user} circle={soleCircle()} />);
    expect(screen.getByText(/Joining another circle leaves this one/i)).toBeInTheDocument();
  });

  it('joins the new circle before leaving the old one', async () => {
    const order = [];
    joinCircleByCode.mockImplementation(async () => {
      order.push('join');
      return makeCircle({ id: 'YYYYYY' });
    });
    leaveSoleMemberCircle.mockImplementation(async () => {
      order.push('leave');
    });

    render(<CircleManager user={user} circle={soleCircle()} />);
    submitCode('yyyyyy');

    await waitFor(() => expect(leaveSoleMemberCircle).toHaveBeenCalledWith('XXXXXX'));
    expect(joinCircleByCode).toHaveBeenCalledWith('YYYYYY', 'user-1');
    expect(order).toEqual(['join', 'leave']);
    await waitFor(() => expect(screen.getByPlaceholderText(/Invite Code/i)).toHaveValue(''));
  });

  it('does not leave when the entered code is the current circle', async () => {
    joinCircleByCode.mockResolvedValue(soleCircle());

    render(<CircleManager user={user} circle={soleCircle()} />);
    submitCode('xxxxxx');

    await waitFor(() => expect(joinCircleByCode).toHaveBeenCalledWith('XXXXXX', 'user-1'));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Join$/i })).toBeInTheDocument());
    expect(leaveSoleMemberCircle).not.toHaveBeenCalled();
  });

  it('does not leave when the join fails', async () => {
    joinCircleByCode.mockRejectedValue(new Error('Could not join circle "YYYYYY".'));

    render(<CircleManager user={user} circle={soleCircle()} />);
    submitCode('YYYYYY');

    expect(await screen.findByText(/Could not join circle/i)).toBeInTheDocument();
    expect(leaveSoleMemberCircle).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText(/Invite Code/i)).toHaveValue('YYYYYY');
  });

  it('shows an error after a failed leave and leaves the form ready for a retry', async () => {
    joinCircleByCode.mockResolvedValue(makeCircle({ id: 'YYYYYY' }));
    leaveSoleMemberCircle
      .mockRejectedValueOnce(new Error('Could not leave your previous circle: offline'))
      .mockResolvedValueOnce(undefined);

    render(<CircleManager user={user} circle={soleCircle()} />);
    submitCode('YYYYYY');

    expect(await screen.findByText(/Could not leave your previous circle/i)).toBeInTheDocument();
    const input = screen.getByPlaceholderText(/Invite Code/i);
    expect(input).toHaveValue('YYYYYY');

    fireEvent.click(screen.getByRole('button', { name: /^Join$/i }));
    await waitFor(() => expect(leaveSoleMemberCircle).toHaveBeenCalledTimes(2));
    expect(joinCircleByCode).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(input).toHaveValue(''));
    expect(screen.queryByText(/Could not leave your previous circle/i)).not.toBeInTheDocument();
  });

  it('never leaves from the no-circle view', async () => {
    joinCircleByCode.mockResolvedValue(makeCircle({ id: 'YYYYYY' }));

    render(<CircleManager user={user} circle={null} />);
    submitCode('YYYYYY');

    await waitFor(() => expect(joinCircleByCode).toHaveBeenCalled());
    expect(leaveSoleMemberCircle).not.toHaveBeenCalled();
  });
});
