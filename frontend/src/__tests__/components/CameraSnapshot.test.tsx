import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { render } from '../utils';
import { CameraTile } from '../../components/CameraTile';

const tile = (props: Partial<React.ComponentProps<typeof CameraTile>> = {}) => (
  <CameraTile printerId={7} printerName="Camera" mode="snapshot" snapshotIntervalMs={1000} connected {...props} />
);
const tick = async (ms = 1000) => { await act(async () => { vi.advanceTimersByTime(ms); }); };
const event = async (img: Element, name: 'load' | 'error') => {
  await act(async () => { img.dispatchEvent(new Event(name)); });
};
const images = (container: HTMLElement) => [...container.querySelectorAll('img')];

describe('camera wall snapshots', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(global, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps the loaded frame during a slow refresh and promotes the same loaded image', async () => {
    const view = render(<StrictMode>{tile()}</StrictMode>);
    await act(async () => {});
    const first = screen.getByAltText('Camera') as HTMLImageElement;
    expect(first.parentElement).toHaveClass('isolate');
    await event(first, 'load');
    const firstSrc = first.src;
    await tick();
    const pending = images(view.container).find((img) => img !== first)!;
    const pendingSrc = pending.src;
    expect(first).toHaveStyle({ opacity: '1' });
    expect(pending).toHaveStyle({ opacity: '0' });
    await tick(5000);
    expect(images(view.container)).toHaveLength(2);
    expect(first.src).toBe(firstSrc);
    await event(pending, 'load');
    expect(screen.getByAltText('Camera')).toBe(pending);
    expect(pending.src).toBe(pendingSrc);
    expect(pending).toHaveClass('transition-opacity', 'duration-150');
    expect(pending).toHaveStyle({ opacity: '1', zIndex: '1' });
    expect(first).toHaveStyle({ opacity: '1', zIndex: '0' });
    await tick(199);
    expect(first.isConnected).toBe(true);
    await tick(1);
    expect(first.isConnected).toBe(false);
    expect(first.getAttribute('src')).toBeNull();
  });

  it('keeps a good frame for one failed attempt and shows no signal after the retry', async () => {
    const view = render(tile());
    await act(async () => {});
    const first = screen.getByAltText('Camera');
    await event(first, 'load');
    await tick();
    const failed = images(view.container).find((img) => img !== first)!;
    await event(failed, 'error');
    expect(screen.getByAltText('Camera')).toBe(first);
    await tick();
    const retry = images(view.container).find((img) => img !== first)!;
    await event(failed, 'load');
    expect(screen.getByAltText('Camera')).toBe(first);
    await event(retry, 'error');
    expect(screen.getByText('No signal')).toBeInTheDocument();
    await tick(10_000);
    expect(images(view.container)).toHaveLength(0);
  });

  it('remounts on external/built-in source switches and ignores late old events', async () => {
    vi.mocked(localStorage.getItem).mockReset();
    const view = render(tile({ hasExternalCamera: true }));
    await act(async () => {});
    const external = screen.getByAltText('Camera') as HTMLImageElement;
    expect(new URL(external.src).searchParams.get('source')).toBe('external');
    await event(external, 'load');
    await tick();
    const oldPending = images(view.container).find((img) => img !== external)!;

    fireEvent.click(screen.getByRole('button', { name: 'Built-in' }));
    await act(async () => {});
    const builtin = screen.getByAltText('Camera') as HTMLImageElement;
    expect(builtin).not.toBe(external);
    expect(new URL(builtin.src).searchParams.get('source')).toBe('builtin');
    expect(external.getAttribute('src')).toBeNull();
    expect(oldPending.getAttribute('src')).toBeNull();
    await event(oldPending, 'load');
    await event(oldPending, 'error');
    expect(screen.getByAltText('Camera')).toBe(builtin);
    await event(builtin, 'load');

    fireEvent.click(screen.getByRole('button', { name: 'External' }));
    await act(async () => {});
    const replacement = screen.getByAltText('Camera') as HTMLImageElement;
    expect(new URL(replacement.src).searchParams.get('source')).toBe('external');
    expect(builtin.getAttribute('src')).toBeNull();
    await event(builtin, 'error');
    expect(screen.getByAltText('Camera')).toBe(replacement);
    expect(screen.queryByText('No signal')).toBeNull();
  });

  it('does not restore an old live viewer after switching sources in snapshot mode', async () => {
    vi.mocked(localStorage.getItem).mockReset();
    const view = render(tile({ mode: 'live', hasExternalCamera: true }));
    await act(async () => {});
    const oldLive = screen.getByAltText('Camera') as HTMLImageElement;
    await event(oldLive, 'load');
    view.rerender(tile({ hasExternalCamera: true }));
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Built-in' }));
    await act(async () => {});
    view.rerender(tile({ mode: 'live', hasExternalCamera: true }));
    await act(async () => {});
    const liveImages = images(view.container);
    expect(liveImages).toHaveLength(1);
    expect(new URL(liveImages[0].src).searchParams.get('source')).toBe('builtin');
    expect(oldLive.getAttribute('src')).toBeNull();
  });

  it('cleans up on printer changes, disconnect and live mode', async () => {
    const view = render(tile());
    await act(async () => {});
    const first = screen.getByAltText('Camera') as HTMLImageElement;
    await event(first, 'load');
    await tick();
    const pending = images(view.container).find((img) => img !== first)!;
    view.rerender(tile({ printerId: 8 }));
    await act(async () => {});
    expect(first.getAttribute('src')).toBeNull();
    expect(pending.getAttribute('src')).toBeNull();
    const replacement = screen.getByAltText('Camera') as HTMLImageElement;
    expect(replacement.src).toContain('/printers/8/');
    await event(pending, 'load');
    expect(screen.getByAltText('Camera')).toBe(replacement);
    view.rerender(tile({ printerId: 8, mode: 'live' }));
    await act(async () => {});
    const live = screen.getByAltText('Camera') as HTMLImageElement;
    expect(live.src).toContain('/camera/stream');
    expect(replacement.getAttribute('src')).toBeNull();
    view.rerender(tile({ printerId: 8, connected: false }));
    await act(async () => {});
    expect(live.getAttribute('src')).toBeNull();
  });
});
