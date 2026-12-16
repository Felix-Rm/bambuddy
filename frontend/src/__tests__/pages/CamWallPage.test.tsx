/**
 * Standalone Cam Wall page (#2531).
 *
 * The assertions that carry weight are the kiosk ones: a wall on a TV must not
 * offer controls it cannot honour, must not name the file on the bed, and must
 * carry its token into the <img> URLs — an MJPEG tag has no Authorization
 * header, so a missing token means a wall of broken images.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render as rtlRender } from '@testing-library/react';
import { ThemeProvider } from '../../contexts/ThemeContext';
import { ToastProvider } from '../../contexts/ToastContext';
import { AuthProvider } from '../../contexts/AuthContext';
import { CamWallPage } from '../../pages/CamWallPage';
import { api, getStreamToken } from '../../api/client';

const KIOSK_TOKEN = 'bblt_abcdefgh_secretsecretsecret';

const FEED = [
  {
    id: 7,
    name: 'X1C-Lab',
    camera_rotation: 0,
    connected: true,
    state: 'RUNNING',
    progress: 42,
    remaining_time: 33,
    layer_num: 120,
    total_layers: 300,
    hms_errors: [],
  },
];

// The page renders outside the app layout, so it supplies its own route context.
// The shared render() util hard-codes BrowserRouter with no way to seed a query
// string, and the query string is the whole point here.
function renderAt(search: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return rtlRender(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/camwall${search}`]}>
        <AuthProvider>
          <ThemeProvider>
            <ToastProvider>
              <CamWallPage />
            </ToastProvider>
          </ThemeProvider>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('CamWallPage — kiosk mode', () => {
  beforeEach(() => {
    vi.spyOn(api, 'getCamWallPrinters').mockResolvedValue(FEED);
    // AuthProvider probes /auth/me on mount; a kiosk browser has no session.
    vi.spyOn(global, 'fetch').mockResolvedValue(new Response(null, { status: 401 }));
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('fetches the wall with the URL token and renders a tile per printer', async () => {
    renderAt(`?token=${KIOSK_TOKEN}`);

    await waitFor(() => expect(screen.getByText('X1C-Lab')).toBeInTheDocument());
    expect(api.getCamWallPrinters).toHaveBeenCalledWith(KIOSK_TOKEN);
  });

  it('carries the token into the stream URL', async () => {
    renderAt(`?token=${KIOSK_TOKEN}`);

    await waitFor(() => expect(screen.getByText('X1C-Lab')).toBeInTheDocument());
    // Tiles start paused (jsdom's IntersectionObserver never reports a tile as
    // on-screen), and a paused tile renders no <img> at all. So assert on the
    // module-level token those URLs are built from, which is what CameraTile
    // reads through withStreamToken().
    expect(getStreamToken()).toBe(KIOSK_TOKEN);
  });

  it('offers no settings popover — a TV has nobody standing at it', async () => {
    renderAt(`?token=${KIOSK_TOKEN}`);

    await waitFor(() => expect(screen.getByText('X1C-Lab')).toBeInTheDocument());
    expect(screen.queryByTitle('Cam wall settings')).not.toBeInTheDocument();
  });

  it('renders tiles inert — click-through would need a session the token has not got', async () => {
    renderAt(`?token=${KIOSK_TOKEN}`);

    await waitFor(() => expect(screen.getByText('X1C-Lab')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /X1C-Lab/ })).not.toBeInTheDocument();
  });

  it('refuses to honour ?status=full — a kiosk wall never names the part on the bed', async () => {
    renderAt(`?token=${KIOSK_TOKEN}&status=full`);

    await waitFor(() => expect(screen.getByText('X1C-Lab')).toBeInTheDocument());
    // 'full' is what adds the progress/layer strip. Capped to 'compact', so the
    // strip must be absent even though the feed says the printer is at 42%.
    expect(screen.queryByText('42%')).not.toBeInTheDocument();
    expect(screen.queryByText(/Layer 120/)).not.toBeInTheDocument();
  });

  it('shows a printer heating for its next job (#3839)', async () => {
    vi.mocked(api.getCamWallPrinters).mockResolvedValue([
      { ...FEED[0], state: 'FINISH', queue_preheat: { stage: 'preheat', soak_seconds: 300, soak_ends_at: null } },
    ]);
    renderAt(`?token=${KIOSK_TOKEN}`);

    expect(await screen.findByText('Preheating')).toBeInTheDocument();
    expect(screen.queryByText('Finished')).not.toBeInTheDocument();
  });

  it('says so plainly when the token has expired or been revoked', async () => {
    vi.spyOn(api, 'getCamWallPrinters').mockRejectedValue(new Error('401'));
    renderAt(`?token=${KIOSK_TOKEN}`);

    await waitFor(() =>
      expect(screen.getByText(/no longer valid/i)).toBeInTheDocument(),
    );
  });
});

describe('CamWallPage — signed out, no token', () => {
  beforeEach(() => {
    vi.spyOn(api, 'getCamWallPrinters').mockResolvedValue(FEED);
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not reach for the kiosk feed without a token', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(new Response(null, { status: 401 }));
    renderAt('');
    await act(async () => {
      await Promise.resolve();
    });

    // No token means this is an ordinary app page; it must fall back to the
    // session-authenticated printers API (or bounce to /login), never to the
    // kiosk endpoint.
    expect(api.getCamWallPrinters).not.toHaveBeenCalled();
  });
});

describe('CamWallPage — best-fit layout', () => {
  beforeEach(() => {
    vi.spyOn(api, 'getCamWallPrinters').mockResolvedValue(FEED);
    vi.spyOn(global, 'fetch').mockResolvedValue(new Response(null, { status: 401 }));
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(450);
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['xl', 'S', 'huge'])(
    'uses the available space for best-fit even with the legacy ?size=%s parameter',
    async (size) => {
      renderAt(`?token=${KIOSK_TOKEN}&size=${size}`);
      await waitFor(() => expect(screen.getByText('X1C-Lab')).toBeInTheDocument());

      const host = screen.getByTestId('camwall-grid');
      const grid = host.firstElementChild as HTMLElement;
      expect(grid.style.gridTemplateColumns).toBe('repeat(1, 800px)');
      expect(grid.style.gridTemplateRows).toBe('repeat(1, 450px)');
      expect(grid.querySelector('[data-printer-id="7"]')).toHaveStyle({ width: '800px', height: '450px' });
    },
  );

  it('packs four printers in a 2×2 grid', async () => {
    vi.mocked(api.getCamWallPrinters).mockResolvedValue(
      Array.from({ length: 4 }, (_, i) => ({ ...FEED[0], id: i + 1, name: `Printer ${i + 1}` })),
    );
    renderAt(`?token=${KIOSK_TOKEN}`);
    await waitFor(() => expect(screen.getByText('Printer 1')).toBeInTheDocument());

    const grid = screen.getByTestId('camwall-grid').firstElementChild as HTMLElement;
    expect(grid.style.gridTemplateColumns).toMatch(/^repeat\(2, /);
    expect(grid.style.gridTemplateRows).toMatch(/^repeat\(2, /);
    expect(grid.querySelectorAll('[data-printer-id]')).toHaveLength(4);
  });
});
