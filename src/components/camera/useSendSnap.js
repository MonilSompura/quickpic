import { useRef, useState } from 'react';
import { publishSnap } from '../../utils/firebaseService';

/**
 * Caption, filter, and the publish action for a captured snap.
 *
 * Publish path (Requirements 2.1, 13.1): the captured data URL is handed to
 * `publishSnap`, which produces the two-tier thumb+full payload via
 * `makeSnapPayload` (enforcing the 64 KB / 300 KB caps) and writes the paired
 * `snaps/{id}` + `snapImages/{id}` documents. The caption is passed unmodified
 * so `publishSnap` sanitizes and truncates it exactly once (avoiding the
 * non-idempotent double-sanitization of defect A9).
 *
 * @param {object} options
 * @param {object|null} options.user signed-in user
 * @param {string|null} options.circleId circle the snap is published into
 * @param {(snap: object) => void} [options.onSnapSent]
 * @param {() => void} [options.onRequestAuth]
 * @param {string|null} options.capturedImage the photo on screen, or null
 * @param {() => Promise<string>} options.compose bakes the doodle into the photo
 * @param {() => void} options.reset clears the photo and doodle after a send
 * @param {(message: string|null) => void} options.setSecurityError send feedback
 */
export function useSendSnap({
  user,
  circleId,
  onSnapSent,
  onRequestAuth,
  capturedImage,
  compose,
  reset,
  setSecurityError,
}) {
  const [selectedFilter, setSelectedFilter] = useState('normal');
  const [caption, setCaption] = useState('');
  const [isSending, setIsSending] = useState(false);

  // Synchronous in-flight guard: `isSending` state only updates on the next
  // render, so a fast double tap would otherwise publish twice.
  const sendingRef = useRef(false);

  const sendSnap = async () => {
    if (sendingRef.current) return;
    sendingRef.current = true;

    try {
      if (!capturedImage) return;
      setSecurityError(null);

      if (!user || !user.uid) {
        if (onRequestAuth) onRequestAuth();
        setSecurityError('Authentication required to send photos.');
        return;
      }

      if (!circleId) {
        setSecurityError('Join or create a circle before sending a photo.');
        return;
      }

      setIsSending(true);

      // Bake the doodle into the image before publishing, so what the user drew
      // is what the recipient receives. The selected FILTER is not baked in: it
      // travels as `filterStyle` metadata and is applied as a CSS class at every
      // in-app render site, which keeps the stored image unfiltered and the
      // filter changeable. (The native home screen widget applies the same filter
      // when it renders, see SnapFilters.java.)
      const imageDataUrl = await compose();

      const snap = await publishSnap(
        {
          circleId,
          caption,
          filterStyle: selectedFilter,
          imageDataUrl,
        },
        user
      );

      if (onSnapSent) onSnapSent(snap);

      setCaption('');
      reset();
    } catch (err) {
      // Surface the real failure; publishSnap never fabricates success.
      console.error('Failed to send snap:', err);
      setSecurityError(err.message || 'Failed to send photo.');
    } finally {
      // Released on every exit (success, failure, or a validation return) so a
      // failed or rejected send can be retried.
      sendingRef.current = false;
      setIsSending(false);
    }
  };

  return {
    caption,
    setCaption,
    selectedFilter,
    setSelectedFilter,
    isSending,
    sendSnap,
  };
}
