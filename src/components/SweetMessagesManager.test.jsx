import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';

vi.mock('../utils/sweetMessageService', () => ({
  MAX_SWEET_MESSAGE_LENGTH: 120,
  createSweetMessage: vi.fn(),
  deleteSweetMessage: vi.fn(),
  fetchMySweetMessages: vi.fn(),
  fetchSweetMessageSettings: vi.fn(),
  saveHiddenBuiltinIds: vi.fn(),
  updateSweetMessage: vi.fn(),
}));
vi.mock('../utils/sweetMessages', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, loadSweetMessages: vi.fn() };
});

const service = await import('../utils/sweetMessageService');
const { loadSweetMessages, tagSweetLines } = await import('../utils/sweetMessages');
const { default: SweetMessagesManager, BUILTIN_PAGE_SIZE } = await import('./SweetMessagesManager');

const HER = { uid: 'her', name: 'Her', email: 'her@example.com' };
const MONIL = { uid: 'monil', name: 'Monil', email: 'monil@example.com' };
const CIRCLE = { id: 'c1' };

const CUTE_COUNT = BUILTIN_PAGE_SIZE + 7;
const MOTIVATIONAL_COUNT = 3;
const POOL = Object.freeze([
  ...tagSweetLines(Array.from({ length: CUTE_COUNT }, (_, i) => `cute line ${i + 1}`), 'cute'),
  ...tagSweetLines(
    Array.from({ length: MOTIVATIONAL_COUNT }, (_, i) => `boost line ${i + 1}`),
    'motivational'
  ),
]);
const TOTAL = CUTE_COUNT + MOTIVATIONAL_COUNT;

const mine = (id, text, category = 'cute') => ({
  id,
  circleId: 'c1',
  authorId: 'her',
  recipientId: 'monil',
  category,
  text,
});

async function settle() {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function renderManager(props = {}) {
  render(
    <SweetMessagesManager
      user={HER}
      circle={CIRCLE}
      partnerUid="monil"
      partnerName="Monil"
      {...props}
    />
  );
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  service.fetchMySweetMessages.mockReset().mockResolvedValue([]);
  service.createSweetMessage
    .mockReset()
    .mockImplementation(async ({ text, category }) => mine('new1', text.trim(), category));
  service.updateSweetMessage
    .mockReset()
    .mockImplementation(async (_id, { text, category }) => ({ text: text.trim(), category }));
  service.deleteSweetMessage.mockReset().mockResolvedValue(undefined);
  service.fetchSweetMessageSettings.mockReset().mockResolvedValue({ hiddenBuiltinIds: ['cute-02'] });
  service.saveHiddenBuiltinIds.mockReset().mockImplementation(async (_c, ids) => ids);
  loadSweetMessages.mockReset().mockResolvedValue(POOL);
});

afterEach(() => {
  cleanup();
});

describe('SweetMessagesManager — writing lines', () => {
  it('names the partner in the subtitle', async () => {
    await renderManager();
    expect(screen.getByRole('heading', { name: 'Sweet nothings' })).toBeInTheDocument();
    expect(screen.getByText('Lines that pop up when Monil opens the app')).toBeInTheDocument();
  });

  it('adds a line with the chosen category and shows it in Your lines', async () => {
    await renderManager();
    const box = screen.getByLabelText('New line');
    expect(screen.getByText('0/120')).toBeInTheDocument();
    fireEvent.change(box, { target: { value: 'Go get them' } });
    expect(screen.getByText('11/120')).toBeInTheDocument();

    const picker = screen.getByRole('group', { name: 'Category' });
    fireEvent.click(within(picker).getByRole('button', { name: 'Motivational' }));
    expect(within(picker).getByRole('button', { name: 'Motivational' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await settle();
    expect(service.createSweetMessage).toHaveBeenCalledWith({
      circleId: 'c1',
      recipientId: 'monil',
      category: 'motivational',
      text: 'Go get them',
    });
    expect(screen.getByRole('heading', { name: 'Your lines' })).toBeInTheDocument();
    expect(screen.getByText('Go get them')).toBeInTheDocument();
    expect(box).toHaveValue('');
  });

  it('rolls an add back and restores the draft on error', async () => {
    service.createSweetMessage.mockRejectedValueOnce(new Error('Denied'));
    await renderManager();
    fireEvent.change(screen.getByLabelText('New line'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('Denied');
    expect(screen.queryByRole('heading', { name: 'Your lines' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('New line')).toHaveValue('hello');
  });

  it('is disabled with a hint when no partner has joined', async () => {
    await renderManager({ partnerUid: null, partnerName: null });
    expect(screen.getByLabelText('New line')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByText(/partner needs to join/i)).toBeInTheDocument();
    expect(screen.getByText('Lines that pop up when your partner opens the app')).toBeInTheDocument();
  });

  it('edits a line inline', async () => {
    service.fetchMySweetMessages.mockResolvedValue([mine('a', 'old words')]);
    await renderManager();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Edit line'), { target: { value: 'new words' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await settle();
    expect(service.updateSweetMessage).toHaveBeenCalledWith('a', {
      text: 'new words',
      category: 'cute',
    });
    expect(screen.getByText('new words')).toBeInTheDocument();
    expect(screen.queryByText('old words')).not.toBeInTheDocument();
  });

  it('rolls an edit back on error', async () => {
    service.fetchMySweetMessages.mockResolvedValue([mine('a', 'old words')]);
    service.updateSweetMessage.mockRejectedValueOnce(new Error('Nope'));
    await renderManager();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Edit line'), { target: { value: 'new words' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await settle();
    expect(screen.getByText('old words')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Nope');
  });

  it('deletes only after confirming', async () => {
    service.fetchMySweetMessages.mockResolvedValue([mine('a', 'bye line')]);
    await renderManager();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByText('Delete this line?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(service.deleteSweetMessage).not.toHaveBeenCalled();
    expect(screen.getByText('bye line')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await settle();
    expect(service.deleteSweetMessage).toHaveBeenCalledWith('a');
    expect(screen.queryByText('bye line')).not.toBeInTheDocument();
  });

  it('restores a deleted line on error', async () => {
    service.fetchMySweetMessages.mockResolvedValue([mine('a', 'first'), mine('b', 'second')]);
    service.deleteSweetMessage.mockRejectedValueOnce(new Error('Offline'));
    await renderManager();
    const second = screen.getByText('second').closest('li');
    fireEvent.click(within(second).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(second).getByRole('button', { name: 'Delete' }));
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('Offline');
    const items = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(items[0]).toContain('first');
    expect(items[1]).toContain('second');
  });
});

describe('SweetMessagesManager — built-in lines', () => {
  const expand = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Built-in lines' }));
    await settle();
  };

  it('is not offered to the surprise audience', async () => {
    await renderManager();
    expect(screen.queryByRole('button', { name: 'Built-in lines' })).not.toBeInTheDocument();
    expect(loadSweetMessages).not.toHaveBeenCalled();
  });

  it.each([
    ['name and email both non-Monil', { uid: 'u', name: 'Her', email: 'her@example.com' }],
    ['a non-Monil name with no email', { uid: 'u', name: 'Her' }],
    ['a non-Monil email with no name', { uid: 'u', email: 'her@example.com' }],
    ['a name close to but not Monil', { uid: 'u', name: 'Moni', email: 'mon.il@example.com' }],
  ])('hides the Built-in lines toggle from a non-Monil user: %s', async (_label, other) => {
    await renderManager({ user: other });
    expect(screen.queryByRole('button', { name: 'Built-in lines' })).not.toBeInTheDocument();
    expect(screen.queryByText(/built-in/i)).not.toBeInTheDocument();
    expect(loadSweetMessages).not.toHaveBeenCalled();
  });

  it.each([
    ['by name only', { uid: 'm', name: 'Monil S', email: 'someone@example.com' }],
    ['by email only', { uid: 'm', name: 'Me', email: 'MONIL.ds@example.com' }],
  ])('shows the Built-in lines toggle to Monil identified %s', async (_label, monil) => {
    await renderManager({ user: monil, partnerUid: 'her' });
    expect(screen.getByRole('button', { name: 'Built-in lines' })).toBeInTheDocument();
  });

  it('is offered to Monil and loads only when expanded', async () => {
    await renderManager({ user: MONIL, partnerUid: 'her', partnerName: 'Her' });
    const toggle = screen.getByRole('button', { name: 'Built-in lines' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(loadSweetMessages).not.toHaveBeenCalled();
    expect(service.fetchSweetMessageSettings).not.toHaveBeenCalled();

    await expand();
    expect(loadSweetMessages).toHaveBeenCalledTimes(1);
    expect(service.fetchSweetMessageSettings).toHaveBeenCalledWith('c1');
    expect(screen.getByText(`${TOTAL - 1} of ${TOTAL} showing`)).toBeInTheDocument();
    expect(screen.getByText(`Cute · ${CUTE_COUNT - 1} of ${CUTE_COUNT} showing`)).toBeInTheDocument();
    expect(
      screen.getByText(`Motivational · ${MOTIVATIONAL_COUNT} of ${MOTIVATIONAL_COUNT} showing`)
    ).toBeInTheDocument();
  });

  it('renders a page at a time', async () => {
    await renderManager({ user: MONIL, partnerUid: 'her' });
    await expand();
    expect(screen.getByText(`cute line ${BUILTIN_PAGE_SIZE}`)).toBeInTheDocument();
    expect(screen.queryByText(`cute line ${BUILTIN_PAGE_SIZE + 1}`)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: `Show ${CUTE_COUNT - BUILTIN_PAGE_SIZE} more` }));
    expect(screen.getByText(`cute line ${CUTE_COUNT}`)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /more$/ })).not.toBeInTheDocument();
  });

  it('hides and shows a line, saving the whole list with the built-in count', async () => {
    await renderManager({ user: MONIL, partnerUid: 'her' });
    await expand();
    const hide = screen.getByRole('button', { name: 'Hide: cute line 1' });
    expect(hide).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(hide);
    await settle();
    expect(service.saveHiddenBuiltinIds).toHaveBeenLastCalledWith(
      'c1',
      expect.arrayContaining(['cute-01', 'cute-02']),
      TOTAL
    );
    expect(screen.getByText(`${TOTAL - 2} of ${TOTAL} showing`)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show: cute line 2' }));
    await settle();
    expect(service.saveHiddenBuiltinIds).toHaveBeenLastCalledWith('c1', ['cute-01'], TOTAL);
    expect(screen.getByText(`${TOTAL - 1} of ${TOTAL} showing`)).toBeInTheDocument();
  });

  it('rolls a hide back on error', async () => {
    service.saveHiddenBuiltinIds.mockRejectedValueOnce(new Error('Denied'));
    await renderManager({ user: MONIL, partnerUid: 'her' });
    await expand();
    fireEvent.click(screen.getByRole('button', { name: 'Hide: cute line 1' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Denied'));
    expect(screen.getByRole('button', { name: 'Hide: cute line 1' })).toBeInTheDocument();
    expect(screen.getByText(`${TOTAL - 1} of ${TOTAL} showing`)).toBeInTheDocument();
  });

  const cuteIds = POOL.filter((line) => line.category === 'cute').map((line) => line.id);
  const motivationalIds = POOL.filter((line) => line.category === 'motivational').map((line) => line.id);

  it('hides every line in one category with one save, leaving the other alone', async () => {
    await renderManager({ user: MONIL, partnerUid: 'her' });
    await expand();

    fireEvent.click(screen.getByRole('button', { name: 'Hide all cute lines' }));
    // Optimistic: the counts move before the save settles.
    expect(screen.getByText(`Cute · 0 of ${CUTE_COUNT} showing`)).toBeInTheDocument();
    await settle();

    expect(service.saveHiddenBuiltinIds).toHaveBeenCalledTimes(1);
    const [circleId, ids, total] = service.saveHiddenBuiltinIds.mock.calls[0];
    expect(circleId).toBe('c1');
    expect(total).toBe(TOTAL);
    expect([...ids].sort()).toEqual([...cuteIds].sort());
    expect(screen.getByText(`${MOTIVATIONAL_COUNT} of ${TOTAL} showing`)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide all cute lines' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Show all cute lines' })).toBeEnabled();
  });

  it('shows every line in one category with one save', async () => {
    service.fetchSweetMessageSettings.mockResolvedValue({
      hiddenBuiltinIds: ['cute-02', ...motivationalIds],
    });
    await renderManager({ user: MONIL, partnerUid: 'her' });
    await expand();

    fireEvent.click(screen.getByRole('button', { name: 'Show all motivational lines' }));
    await settle();

    expect(service.saveHiddenBuiltinIds).toHaveBeenCalledTimes(1);
    expect(service.saveHiddenBuiltinIds).toHaveBeenLastCalledWith('c1', ['cute-02'], TOTAL);
    expect(
      screen.getByText(`Motivational · ${MOTIVATIONAL_COUNT} of ${MOTIVATIONAL_COUNT} showing`)
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show all motivational lines' })).toBeDisabled();
  });

  it('disables Hide all when all are hidden and Show all when none are', async () => {
    service.fetchSweetMessageSettings.mockResolvedValue({
      hiddenBuiltinIds: ['cute-02', ...motivationalIds],
    });
    await renderManager({ user: MONIL, partnerUid: 'her' });
    await expand();

    expect(screen.getByRole('button', { name: 'Hide all motivational lines' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Show all motivational lines' })).toBeEnabled();
    // Cute has one hidden line (cute-02), so both are available.
    expect(screen.getByRole('button', { name: 'Hide all cute lines' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Show all cute lines' })).toBeEnabled();
  });

  it('disables Show all when nothing in the category is hidden', async () => {
    await renderManager({ user: MONIL, partnerUid: 'her' });
    await expand();

    expect(screen.getByRole('button', { name: 'Show all motivational lines' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Hide all motivational lines' })).toBeEnabled();
  });

  it('rolls a Hide all back on error, keeping earlier hides', async () => {
    service.saveHiddenBuiltinIds.mockRejectedValueOnce(new Error('Denied'));
    await renderManager({ user: MONIL, partnerUid: 'her' });
    await expand();

    fireEvent.click(screen.getByRole('button', { name: 'Hide all cute lines' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Denied'));

    expect(screen.getByText(`Cute · ${CUTE_COUNT - 1} of ${CUTE_COUNT} showing`)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show: cute line 2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide all cute lines' })).toBeEnabled();
  });

  it('queues a Hide all behind an in-flight toggle and writes the latest list', async () => {
    let release;
    service.saveHiddenBuiltinIds.mockImplementationOnce(
      (_c, ids) => new Promise((resolve) => { release = () => resolve(ids); })
    );
    await renderManager({ user: MONIL, partnerUid: 'her' });
    await expand();

    fireEvent.click(screen.getByRole('button', { name: 'Hide: boost line 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide all cute lines' }));
    await settle();
    expect(service.saveHiddenBuiltinIds).toHaveBeenCalledTimes(1);

    await act(async () => release());
    await settle();
    expect(service.saveHiddenBuiltinIds).toHaveBeenCalledTimes(2);
    const [, ids] = service.saveHiddenBuiltinIds.mock.calls[1];
    expect([...ids].sort()).toEqual([...cuteIds, 'motivational-01'].sort());
  });

  it('offers a retry when the lines fail to load', async () => {
    loadSweetMessages.mockRejectedValueOnce(new Error('chunk failed'));
    await renderManager({ user: MONIL, partnerUid: 'her' });
    await expand();
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn.t load/i);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await settle();
    expect(screen.getByText(`${TOTAL - 1} of ${TOTAL} showing`)).toBeInTheDocument();
  });
});
