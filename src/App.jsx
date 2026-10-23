import React, { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import CameraSnap from './components/CameraSnap';
import ProfileMenu from './components/ProfileMenu';
import PrivacyPolicyLink from './components/PrivacyPolicyLink';
import { importAuthModal, importSurpriseOverlay, importProfileMenuPanel } from './lazyImports';
import { LazyTab, LazyOverlay } from './components/lazy';
import { useAuth } from './hooks/useAuth';
import { useSnapReactions } from './hooks/useSnapReactions';
import { useWidgetSync } from './hooks/useWidgetSync';
import { useCircle } from './hooks/useCircle';
import { useLatestSnap } from './hooks/useLatestSnap';
import { useToast } from './hooks/useToast';
import { useNavMetrics } from './hooks/useNavMetrics';
import { useVisualViewportInset } from './hooks/useVisualViewportInset';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { useConnectionBanner } from './hooks/useConnectionBanner';
import { useSurprise } from './hooks/useSurprise';
import { isSurpriseAudience } from './utils/surpriseAudience';
import { onIdle } from './utils/onIdle';
import { routeForOpen, subscribeOpenRequests } from './utils/openIntent';
import { invalidateLoveReads } from './utils/loveFreshness';
import { nextGreeting, rememberGreetingAudience } from './utils/greetings';
import { signOutUser } from './utils/firebaseService';
import {
  Button,
  EmptyState,
  ToastRegion,
  historyBack,
  setFallbackPopHandler,
  whenHistorySettled,
} from './components/ui';
import {
  Camera,
  Heart,
  ShieldCheck,
  Image as ImageIcon,
  UserCircle,
  AlertTriangle,
  Copy,
  Share2,
  Users,
  WifiOff,
} from 'lucide-react';

/**
 * App — the shell.
 *
 * This component is routing + composition only. It holds no local state for
 * authentication, circle membership, the latest snap, or toasts: those live in
 * the dedicated hooks `useAuth`, `useCircle`, `useLatestSnap`, and `useToast`
 * (Requirement 10.6). The only local state is view/navigation UI (`activeTab`,
 * `isAuthModalOpen`), which is not an auth/circle/snap/toast concern.
 *
 * There is no Express/WebSocket code (Requirement 1.2) — realtime is the
 * Firestore listener behind `useLatestSnap`, which re-subscribes after an error
 * (Requirement 1.6). There is no header user-switcher that changes the active
 * user without authentication (Requirement 5.3); the only way in is Firebase
 * Auth via `AuthModal`. The demo simulator tabs are gone.
 *
 * The two cold tabs — `SnapGallery` and `CircleManager` — are lazy-loaded via
 * `React.lazy` so neither ships in the initial-route bundle (Requirement 10.2).
 * Each render site wraps the lazy component in `<Suspense>` with a loading
 * indicator (Requirement 10.7) and an error boundary that, on a load failure or
 * a 10-second load timeout, shows an error with a retry action while retaining
 * the currently displayed view (Requirement 10.8).
 *
 * The app is single-circle: it always operates on the user's first circle
 * (surfaced by `useCircle`). While the user belongs to no circle, the shell
 * routes to the create-or-join prompt (Requirement 15.5).
 */

/** Import factories for the lazy tabs — kept module-level so they are stable. */
const importSnapGallery = () => import('./components/SnapGallery');
/** Authoring lives with the other "us" screens, so it is lazy like they are. */
const importLoveComposer = () => import('./components/LoveComposer');
const importSweetMessagesManager = () => import('./components/SweetMessagesManager');
const importCircleManager = () => import('./components/CircleManager');
/** The Lovebox inbox of notes and memories from the partner. */
const importPartnerInbox = () => import('./components/PartnerInbox');
/** The latest-photo preview and its reactions only appear on the Lovebox tab. */
const importHomeScreenWidget = () => import('./components/HomeScreenWidget');
const importReactionBar = () => import('./components/ReactionBar');
const LazyReactionBar = lazy(importReactionBar);
/** Holds the compact reaction bar's height while its chunk loads. */
const REACTION_BAR_PLACEHOLDER = <div className="h-11" aria-hidden="true" />;
export { importProfileMenuPanel };
export { LazyTab, LazyOverlay, OverlayLoadError, importWithTimeout } from './components/lazy';

/**
 * The four primary destinations, in bottom-bar order.
 *
 * Module-level because the list never changes; it was previously rebuilt on every
 * render inside the component body.
 */
const NAV_TABS = [
  { id: 'camera', label: 'Snap', icon: Camera },
  // A heart rather than a house. This tab is not a "home" in the navigational sense
  // — it is the latest photo your partner sent you, which is the emotional centre of
  // the app, and a house icon said nothing about that. It also reads clearly against
  // the camera, shield and gallery icons beside it.
  { id: 'home', label: 'Lovebox', icon: Heart },
  { id: 'circle', label: 'Our Nest', icon: ShieldCheck },
  { id: 'gallery', label: 'Memory Jar', icon: ImageIcon },
];

/**
 * Tab the app opens on.
 *
 * Camera, not the latest photo. Sending a photo is the thing you open this app to
 * do; looking at the one you were sent is what the home screen widget is already
 * for, and it is on your home screen before the app is even launched. Landing on
 * the latest photo meant the primary action was always one tap away.
 */
const INITIAL_TAB = 'camera';

/** Element id of the Lovebox "Little things" inbox, scrolled to from a notification. */
const INBOX_ANCHOR_ID = 'little-things';

export default function App() {
  const { user, loading: authLoading } = useAuth();
  const { circle, partnerUid, loading: circleLoading, needsCircle } = useCircle(user);
  // `snapError` is surfaced, not discarded. The hook deliberately retains the
  // last delivered snap on a listener failure (Requirement 4.8); without showing
  // the error, a dead listener looked identical to "no new snaps yet".
  // Watch only the PARTNER's snaps: your home screen widget shows what they sent
  // you, not your own last photo. `partnerUid` is null until someone joins, which
  // tells the hook to watch nothing rather than falling back to your own snaps.
  // Data flow is deliberately linear:
  //   useLatestSnap -> snap -> useSnapReactions -> reactions -> useWidgetSync
  // The widget cache needs the snap AND its reactions, and the reactions can only
  // be looked up once the snap's id is known, so the sync is its own hook at the
  // end of the chain rather than living inside `useLatestSnap`.
  const {
    snap: latestSnap,
    error: snapError,
    fromServer: latestSnapFromServer,
    fromCache: latestSnapFromCache,
  } = useLatestSnap(circle?.id, partnerUid);

  // Offline / reconnecting banner (13.3). `listening` mirrors when
  // `useLatestSnap` holds a subscription: circle and partner both known.
  const online = useOnlineStatus();
  const connectionBanner = useConnectionBanner({
    online,
    listening: Boolean(circle?.id && partnerUid),
    fromCache: latestSnapFromCache,
  });

  const { toast, showToast } = useToast();

  // Reactions on the latest snap. Owned here rather than inside
  // `HomeScreenWidget` so that component stays presentational and memoized.
  const {
    reactions,
    myReaction,
    partnerReactions,
    react,
  } = useSnapReactions(latestSnap?.id, circle?.id, { onToast: showToast });

  // Compact string of every emoji on the snap, for the native widget's top-left
  // corner. Sorted so an unchanged set always produces an identical string, which
  // lets the widget cache de-duplicate on it.
  const reactionSummary = useMemo(
    () =>
      Object.values(reactions)
        .filter((emoji) => typeof emoji === 'string' && emoji !== '')
        .sort()
        .join(''),
    [reactions]
  );

  useWidgetSync(latestSnap, reactionSummary, { fromServer: latestSnapFromServer });

  // The surprise experience. Owned by its own hook for the same reason auth, circle
  // and snaps are: this component stays composition-only.
  //
  // `autoEnabled` gates ONLY the automatic on-open surprise, and only to the person it
  // was built for (see `surpriseAudience`). Everyone else gets `sweetOnly`: an
  // automatic surprise only when their partner wrote them a sweet message.
  const surpriseAudience = isSurpriseAudience(user);
  const {
    surprise,
    remaining: surprisesWaiting,
    nextSurprise,
    dismissSurprise,
    checkNewNotes,
  } = useSurprise({
    user,
    circle,
    autoEnabled: surpriseAudience,
    sweetOnly: Boolean(user) && !surpriseAudience,
  });
  // The loading screen renders before auth resolves, so it reads who signed in
  // last from storage. Written once auth settles; cleared when signed out.
  const signedIn = Boolean(user);
  useEffect(() => {
    if (authLoading) return;
    rememberGreetingAudience(signedIn ? surpriseAudience : null);
  }, [authLoading, signedIn, surpriseAudience]);
  // The partner's name, from the latest photo they sent; null until there is one.
  const partnerName = latestSnap?.senderName || null;

  // Warm the overlay chunks once the browser is idle after first paint, so the
  // first open hits the module cache. A failed prefetch is silent; the
  // on-demand load retries the network.
  useEffect(
    () =>
      onIdle(() => {
        importProfileMenuPanel().catch(() => {});
        importHomeScreenWidget().catch(() => {});
        importReactionBar().catch(() => {});
      }),
    []
  );
  // Publishes `--kb-inset` / `data-kb-open` on <html>; DOM-only, no re-renders.
  useVisualViewportInset();
  const signedOut = !authLoading && !user;
  useEffect(() => {
    if (!signedOut) return undefined;
    return onIdle(() => { importAuthModal().catch(() => {}); });
  }, [signedOut]);

  const [activeTab, setActiveTab] = useState(INITIAL_TAB); // 'camera' | 'home' | 'circle' | 'gallery'
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  // Latches on the first open so the lazily loaded modal stays mounted after it
  // closes; `isOpen` then toggles it and its form state survives a reopen.
  const [authModalRequested, setAuthModalRequested] = useState(false);
  const openAuthModal = useCallback(() => {
    setAuthModalRequested(true);
    setIsAuthModalOpen(true);
  }, []);
  const closeAuthModal = useCallback(() => setIsAuthModalOpen(false), []);

  // Stable identities for every handler passed down, so memoized children are
  // not re-rendered by an unrelated App render (toast, reaction, snap updates).
  //
  // Tab history is one entry deep (13.1): leaving Camera pushes an entry,
  // returning to Camera consumes it, and moves between other tabs replace it.
  // Back on a non-Camera tab therefore lands on Camera, and back on Camera
  // exits. The current tab is read through a ref so `selectTab` stays stable.
  // The ref is written wherever the tab is set, so two taps before a re-render
  // still see the right tab. The back() to Camera is asynchronous, so a tap that
  // follows it waits (`whenHistorySettled`) until its popstate has landed;
  // otherwise its push or replace would hit the entry being left.
  const activeTabRef = useRef(INITIAL_TAB);
  const selectTab = useCallback((id) => {
    whenHistorySettled(() => {
      const current = activeTabRef.current;
      if (current === id) return;
      if (current === 'camera') history.pushState({ snapitTab: id }, '');
      else if (id === 'camera') historyBack();
      else history.replaceState({ snapitTab: id }, '');
      activeTabRef.current = id;
      setActiveTab(id);
    });
  }, []);
  const expandToGallery = useCallback(() => selectTab('gallery'), [selectTab]);
  const openCamera = useCallback(() => selectTab('camera'), [selectTab]);

  // Notification taps (Android intent extras, or the web service worker) open the
  // item: a snap on Lovebox, a reaction's snap in Memory Jar, and notes, memories
  // and unlocks on Lovebox at "Little things", with the love reads refreshed.
  const [galleryOpenRequest, setGalleryOpenRequest] = useState(null);
  const [inboxScrollRequest, setInboxScrollRequest] = useState(0);
  const openRequestRef = useRef(null);
  openRequestRef.current = (request) => {
    const route = routeForOpen(request);
    selectTab(route.tab);
    if (route.snapId) setGalleryOpenRequest({ snapId: route.snapId });
    if (route.inbox) {
      invalidateLoveReads(request.circleId || circle?.id || undefined);
      checkNewNotes?.();
      setInboxScrollRequest((n) => n + 1);
    }
  };
  useEffect(() => subscribeOpenRequests((request) => openRequestRef.current(request)), []);
  // Scrolls once the Lovebox inbox is on screen; retries as loading finishes.
  const scrolledInboxRef = useRef(0);
  const inboxVisible = activeTab === 'home' && Boolean(user) && !authLoading && !circleLoading;
  useEffect(() => {
    if (!inboxScrollRequest || scrolledInboxRef.current === inboxScrollRequest || !inboxVisible) return;
    const anchor = document.getElementById(INBOX_ANCHOR_ID);
    if (!anchor) return;
    scrolledInboxRef.current = inboxScrollRequest;
    anchor.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }, [inboxScrollRequest, inboxVisible]);

  // A back press with no dialog open (dialogStack forwards it here). The popstate
  // caused by `selectTab('camera')` is expected and does not reach it.
  useEffect(() => {
    setFallbackPopHandler(() => {
      activeTabRef.current = 'camera';
      setActiveTab('camera');
    });
    return () => setFallbackPopHandler(null);
  }, []);

  const latestSnapId = latestSnap?.id;
  const reactionBar = useMemo(
    () =>
      latestSnapId ? (
        <Suspense fallback={REACTION_BAR_PLACEHOLDER}>
          <LazyReactionBar
            myReaction={myReaction}
            partnerReactions={partnerReactions}
            onReact={react}
            size="compact"
          />
        </Suspense>
      ) : null,
    [latestSnapId, myReaction, partnerReactions, react]
  );

  const handleLogout = useCallback(async () => {
    try {
      await signOutUser();
      // Auth state clears via the `useAuth` subscription; nothing to set here.
    } catch {
      showToast('Could not sign out. Please try again.');
    }
  }, [showToast]);

  const handleSnapSent = useCallback((snap) => {
    // Stay on the camera rather than jumping to Latest — that tab shows the partner's
    // latest photo, not the one just sent.
    const delivery = snap && snap.notification;
    if (!delivery || delivery.notified) {
      showToast('Snap sent to your nest!');
      return;
    }

    // The snap itself DID save. Be precise about the courtesy notification rather
    // than turning delivery trouble into a false "send failed" message.
    if (delivery.reason === 'no registered devices') {
      showToast('Snap sent. Your partner has not enabled notifications on this device yet.');
    } else if (delivery.reason === 'no other members') {
      showToast('Snap sent. Add your partner to notify them.');
    } else {
      showToast('Snap sent, but the notification could not be delivered.');
    }
  }, [showToast]);

  const isAuthenticated = !!user;

  // The bottom tab bar is only meaningful once there is something to navigate
  // between: signed in AND in a circle. Signed out, or still on the
  // create-or-join prompt, there is exactly one screen, so no nav is rendered —
  // and `<main>` then needs no clearance beneath it either.
  const showBottomNav = isAuthenticated && !needsCircle;

  // Publishes the header's height as `--header-h` on :root, next to the
  // `--nav-h` the bottom nav publishes, so the camera box can size itself
  // against the real chrome at any font scale. No-op without ResizeObserver
  // (jsdom); the index.css fallback applies.
  const headerRef = useRef(null);
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header || typeof ResizeObserver === 'undefined') return undefined;
    const root = document.documentElement;
    const measure = () => {
      const height = header.getBoundingClientRect().height;
      if (height > 0) root.style.setProperty('--header-h', `${height}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--header-h');
    };
  }, []);

  return (
    <div className="min-h-dvh bg-ink-950 text-ink-100 flex flex-col">
      {/* Top Header Navigation */}
      <header ref={headerRef} className="sticky top-0 z-40 border-b border-white/10 bg-ink-950 supports-[backdrop-filter]:bg-ink-950/80 supports-[backdrop-filter]:backdrop-blur-xl safe-x [--safe-x-base:1rem] pb-3 safe-top">
        <div className="max-w-5xl mx-auto flex items-center justify-between gap-2">
          {/* Logo & App Title. The title block is `min-w-0` so it can shrink at
              320 px instead of pushing the account control off the edge. */}
          <div className="flex items-center gap-3 min-w-0">
            {/* Decorative: the title beside it names the app. */}
            <img
              src="/logo.webp"
              alt=""
              width="40"
              height="40"
              decoding="async"
              className="w-10 h-10 shrink-0"
            />
            <div className="min-w-0">
              <h1 className="text-base font-extrabold tracking-tight bg-gradient-to-r from-white via-ink-100 to-brand-300 bg-clip-text text-transparent">
                QuickPic
              </h1>
              <p className="text-xs text-ink-400 hidden sm:block [@media(max-height:499px)]:hidden">Little snaps, big love 💕</p>
            </div>
          </div>

          {/* Navigation is NOT here. The four destinations live in the fixed bottom
              tab bar at the end of this component, where a thumb can reach them —
              the header now carries only branding and the account control. */}

          {/* Right: Auth control. Not rendered until the session is known, so a
              restored session never flashes the Sign in button first. */}
          <div className="flex items-center gap-2">
            {authLoading ? null : isAuthenticated ? (
              <ProfileMenu
                user={user}
                circle={circle}
                partnerUid={partnerUid}
                onSignOut={handleLogout}
              />
            ) : (
              <Button
                variant="primary"
                size="sm"
                icon={<UserCircle />}
                onClick={openAuthModal}
                aria-label="Sign Up / Login"
              >
                <span className="sm:hidden">Sign in</span>
                <span className="hidden sm:inline">Sign Up / Login</span>
              </Button>
            )}
          </div>
        </div>
      </header>

      {/* Main Body View.
          `pb-nav` adds the bottom tab bar's height (plus the device inset) as
          padding so the last element of a long screen — the send button on the
          camera, the final row of the archive — can be scrolled clear of the bar
          instead of sitting permanently underneath it. Without the nav the
          bottom gutter matches the top. `.safe-x` keeps the side gutter narrow
          on phones (0.5rem) so the content gets the width, plus any device inset. */}
      <main
        className={`flex-1 max-w-5xl w-full mx-auto pt-4 md:pt-8 safe-x [--safe-x-base:0.5rem] sm:[--safe-x-base:1rem] md:[--safe-x-base:2rem] ${
          showBottomNav ? 'pb-nav' : 'pb-4 md:pb-8'
        }`}
      >
        {connectionBanner && (
          <div
            role="status"
            className="mx-auto max-w-md mb-3 flex items-center gap-2 px-3 py-2 rounded-control bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs"
          >
            <WifiOff size={14} className="shrink-0" aria-hidden="true" />
            <span>
              {connectionBanner === 'offline'
                ? 'Offline — showing saved photos'
                : 'Reconnecting — showing saved photos'}
            </span>
          </div>
        )}
        {authLoading || (isAuthenticated && circleLoading) ? (
          <LoadingState />
        ) : !isAuthenticated ? (
          <SignInPrompt onSignIn={openAuthModal} />
        ) : needsCircle ? (
          /* No circle yet: prompt to create or join one (Requirement 15.5). */
          <div className="py-6">
            <LazyTab loader={importCircleManager} label="Circle">
              {(CircleManager) => <CircleManager user={user} circle={null} />}
            </LazyTab>
          </div>
        ) : (
          /* TabTransition: keyed on the tab so each switch replays the CSS-only
             `tab-in` entrance. Tab bodies are already conditionally rendered, so
             the key adds no remount beyond the one a tab change already causes. */
          <div key={activeTab} className="motion-safe:animate-tab-in">
            {activeTab === 'home' && (
              <div className="w-full max-w-md mx-auto py-6 [@media(max-height:499px)]:py-3 [--latest-below-h:4rem] [--latest-pad:3rem] [@media(max-height:499px)]:[--latest-pad:2rem] flex flex-col items-center space-y-4">
                {snapError && (
                  <div className="w-full max-w-sm p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs flex items-center space-x-2">
                    <AlertTriangle size={14} className="shrink-0" />
                    <span>
                      Live updates interrupted. Showing the last snap received while we
                      retry.
                    </span>
                  </div>
                )}
                {partnerUid ? (
                  <>
                    <LazyTab loader={importHomeScreenWidget} label="Latest photo">
                      {(HomeScreenWidget) => (
                        <HomeScreenWidget
                          snap={latestSnap}
                          size="large"
                          circleName={circle?.name}
                          onExpand={expandToGallery}
                          reactionBar={reactionBar}
                        />
                      )}
                    </LazyTab>
                    {/* What the partner left for you, below the photo. Lazy, so it
                        stays out of the initial route chunk. */}
                    <div id={INBOX_ANCHOR_ID} className="w-full scroll-mt-24">
                      <LazyTab loader={importPartnerInbox} label="Little things">
                        {(PartnerInbox) => (
                          <PartnerInbox user={user} circle={circle} partnerName={partnerName} />
                        )}
                      </LazyTab>
                    </div>
                  </>
                ) : (
                  <NoPartnerState inviteCode={circle?.inviteCode} onToast={showToast} />
                )}
              </div>
            )}

            {/* Tighter vertical padding than the other tabs: the camera is the one
                screen that has to fit in a single viewport, and the Card's
                `--camera-pad` in CameraSnap is budgeted against this value. */}
            {activeTab === 'camera' && (
              <div className="py-3 [@media(max-height:499px)]:py-1">
                <CameraSnap
                  user={user}
                  circleId={circle?.id}
                  onSnapSent={handleSnapSent}
                  onRequestAuth={openAuthModal}
                  onToast={showToast}
                />
              </div>
            )}

            {activeTab === 'circle' && (
              <div className="py-6 space-y-6">
                {/* Only a sole member has anything here (the join form); a full
                    circle renders no card, so LoveComposer leads without a divider.
                    The invite code lives in the profile menu and on Latest. */}
                {!partnerUid && (
                  <LazyTab loader={importCircleManager} label="Our Nest">
                    {(CircleManager) => <CircleManager user={user} circle={circle} />}
                  </LazyTab>
                )}

                {/* Authoring for the surprise experience. Lives here rather than as its
                    own tab: Circle is already the "us" screen, and a secondary activity
                    should not reshape the app's primary navigation. */}
                <div className={`max-w-md mx-auto${partnerUid ? '' : ' pt-5 border-t border-white/10'}`}>
                  <LazyTab loader={importLoveComposer} label="Little love notes">
                    {(LoveComposer) => (
                      <LoveComposer user={user} circle={circle} partnerUid={partnerUid} />
                    )}
                  </LazyTab>
                </div>

                <div className="max-w-md mx-auto pt-5 border-t border-white/10">
                  <LazyTab loader={importSweetMessagesManager} label="Sweet nothings">
                    {(SweetMessagesManager) => (
                      <SweetMessagesManager
                        user={user}
                        circle={circle}
                        partnerUid={partnerUid}
                        partnerName={partnerName}
                      />
                    )}
                  </LazyTab>
                </div>
              </div>
            )}

            {activeTab === 'gallery' && (
              <div className="py-6">
                <LazyTab loader={importSnapGallery} label="Memory Jar">
                  {(SnapGallery) => (
                    <SnapGallery
                      circleId={circle?.id}
                      currentUid={user?.uid}
                      onOpenCamera={openCamera}
                      onToast={showToast}
                      openRequest={galleryOpenRequest}
                    />
                  )}
                </LazyTab>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Authentication Modal */}
      {authModalRequested && (
        <LazyOverlay loader={importAuthModal} label="sign in">
          {(AuthModal) => (
            <AuthModal
              isOpen={isAuthModalOpen}
              onClose={closeAuthModal}
              onAuthSuccess={closeAuthModal}
            />
          )}
        </LazyOverlay>
      )}

      {/* The surprise reveal: at most one overlay, for the one automatic surprise. */}
      {surprise && (
        <LazyOverlay loader={importSurpriseOverlay} label="your surprise">
          {(SurpriseOverlay) => (
            <SurpriseOverlay
              surprise={surprise}
              onClose={dismissSurprise}
              partnerName={partnerName}
              remaining={surprisesWaiting}
              onNext={nextSurprise}
            />
          )}
        </LazyOverlay>
      )}

      {/* Transient toast (owned by useToast — App holds no toast state) */}
      <ToastRegion message={toast} />


      {/* Fixed bottom tab bar — the app's primary navigation. */}
      {showBottomNav && (
        <BottomNav activeTab={activeTab} onSelect={selectTab} />
      )}

      {/* Footer, only on the screens with no bottom nav (signed out, or still on
          the create-or-join prompt). Stacking a tagline directly above the tab bar
          just crowds the bottom of the screen, and the same line already appears
          as the header subtitle. */}
      {!showBottomNav && !authLoading && (
        <footer className="border-t border-white/10 pt-4 px-6 text-center text-xs text-ink-400 safe-bottom">
          <p>QuickPic • Private live photo sharing, just for the two of you</p>
          <PrivacyPolicyLink />
        </footer>
      )}
    </div>
  );
}

/**
 * BottomNav — the fixed bottom tab bar.
 *
 * The four destinations used to sit in the middle of the sticky header, where the
 * labels collapsed to bare icons below the `sm` breakpoint and every tap meant
 * reaching to the top of the screen. On a phone that is the least reachable part
 * of the display, which is why Instagram and effectively every other photo app put
 * navigation at the bottom and leave only branding and the account avatar on top.
 *
 * Each tab is a labelled column: the icons for Circle and Archive are not
 * self-evident, so unlike Instagram the labels are always visible rather than
 * hidden on small screens. The active tab is marked three ways — accent colour, a
 * tinted pill behind the icon, and `aria-current` — so it does not rely on colour
 * alone.
 *
 * @param {object} props
 * @param {string} props.activeTab currently selected tab id
 * @param {(id: string) => void} props.onSelect
 */
const BottomNav = React.memo(function BottomNav({ activeTab, onSelect }) {
  // Publishes the bar's height as `--nav-h` and, when a label no longer fits its
  // tab (large font scale), switches every label to `sr-only` so the tabs go
  // icon-only while keeping the label as their accessible name.
  const { navRef, compact } = useNavMetrics();
  return (
    <nav
      ref={navRef}
      aria-label="Primary"
      data-compact={compact ? '' : undefined}
      className="fixed bottom-0 left-0 right-0 z-40 border-t border-white/10 bg-ink-950 supports-[backdrop-filter]:bg-ink-950/80 supports-[backdrop-filter]:backdrop-blur-xl safe-nav-inset [html[data-kb-open]_&]:hidden"
    >
      <ul className="max-w-5xl mx-auto flex items-stretch justify-around safe-x [--safe-x-base:0.5rem] pt-1.5 pb-1">
        {NAV_TABS.map(({ id, label, icon: Icon }) => {
          const isActive = activeTab === id;
          return (
            <li key={id} className="flex-1 min-w-0">
              <button
                type="button"
                onClick={() => onSelect(id)}
                aria-current={isActive ? 'page' : undefined}
                className={`w-full min-h-12 min-w-11 flex flex-col items-center justify-center gap-0.5 py-1 rounded-xl pressable transition-[color,opacity,transform] ${
                  isActive ? 'text-brand-400' : 'text-ink-400 hover:text-ink-200'
                }`}
              >
                <span
                  className={`flex items-center justify-center px-3.5 py-1 rounded-full transition-colors ${
                    isActive ? 'bg-brand-500/15' : 'bg-transparent'
                  }`}
                >
                  <Icon size={20} strokeWidth={isActive ? 2.4 : 2} />
                </span>
                {/* `max-w-full` caps the label at the tab's width, so a label that
                    does not fit overflows its own box where the measurement sees it. */}
                <span
                  data-nav-label=""
                  className={`max-w-full text-xs leading-tight font-semibold tracking-wide${compact ? ' sr-only' : ''}`}
                >
                  {label}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
});

/**
 * Bootstrap screen while auth or the circle loads: the logo centred on black,
 * continuous with the native splash, with a greeting picked once per load.
 * The greeting is aria-hidden so the status reads only "Loading QuickPic". It
 * uses a solid colour, not gradient text, so emoji keep their own colours.
 * Animations are motion-safe only.
 */
function LoadingState() {
  const [greeting] = useState(() => nextGreeting());
  return (
    <div
      role="status"
      aria-label="Loading QuickPic"
      className="fixed inset-0 z-50 bg-ink-950 flex flex-col items-center justify-center px-6"
    >
      <img
        src="/logo.webp"
        alt=""
        width="96"
        height="96"
        decoding="async"
        className="w-24 h-24 motion-safe:animate-pulse"
      />
      <p
        aria-hidden="true"
        className="mt-4 max-w-full text-sm font-semibold text-center break-words text-brand-300 motion-safe:animate-pop-in"
      >
        {greeting}
      </p>
    </div>
  );
}

/**
 * Latest view before a partner has joined: shows the invite code and one action,
 * native share where available, otherwise copy to clipboard.
 *
 * @param {object} props
 * @param {string} [props.inviteCode]
 * @param {(message: string) => void} props.onToast
 */
const NoPartnerState = React.memo(function NoPartnerState({ inviteCode, onToast }) {
  const code = inviteCode || '';
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const copyCode = useCallback(async () => {
    if (!code) return;
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('Clipboard unavailable');
      }
      await navigator.clipboard.writeText(code);
      onToast('Invite code copied');
    } catch {
      onToast(`Your invite code is ${code}`);
    }
  }, [code, onToast]);

  const shareCode = useCallback(async () => {
    if (!code) return;
    try {
      await navigator.share({ text: `Join me on QuickPic with invite code ${code}` });
    } catch (err) {
      // The user dismissed the share sheet: nothing went wrong.
      if (err && err.name === 'AbortError') return;
      await copyCode();
    }
  }, [code, copyCode]);

  const action = useMemo(
    () =>
      canShare
        ? { label: 'Share invite code', onClick: shareCode, icon: <Share2 /> }
        : { label: 'Copy invite code', onClick: copyCode, icon: <Copy /> },
    [canShare, shareCode, copyCode]
  );

  return (
    <EmptyState
      icon={Users}
      title="Waiting for your partner"
      message="Share this code so they can join. Their photos will show up here and on your widget."
      action={code ? action : undefined}
    >
      {code ? (
        <p className="text-lg font-mono tracking-widest text-ink-200 select-all">{code}</p>
      ) : null}
    </EmptyState>
  );
});

/** Prompt shown when no one is signed in — the only entry is Firebase Auth. */
function SignInPrompt({ onSignIn }) {
  return (
    <EmptyState
      icon={UserCircle}
      title="Sign in to QuickPic"
      message="Sign in or create an account to pair with your partner and start sharing live photos."
      action={{ label: 'Sign Up / Login', onClick: onSignIn, icon: <UserCircle /> }}
      className="py-24"
    />
  );
}
