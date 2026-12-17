import { beforeEach, describe, expect, it } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { PrinterStatus } from '../../api/client';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { render } from '../utils';
import { server } from '../mocks/server';
import { PrintersPage } from '../../pages/PrintersPage';

const printer = {
  id: 22, name: 'Rack H3C', model: 'H3C', enabled: true, nozzle_diameter: 0.4,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
};
const slot = (id: number, addr_id: number) => ({
  id, addr_id, nozzle_type: 'HS01', nozzle_diameter: '0.4', wear: 0, stat: 0, max_temp: 300,
  serial_number: '', filament_color: '', filament_id: '', filament_type: '',
});
const baseStatus = {
  connected: true, state: 'IDLE', progress: 0, layer_num: 0, total_layers: 0,
  temperatures: { nozzle: 25, bed: 25 }, remaining_time: 0, wifi_signal: -50,
  ams: [{ id: 32, ams_type: 6, tray: [] }], vt_tray: [],
};
const usePrinter = (model: string) => server.use(
  http.get('/api/v1/printers/', () => HttpResponse.json([{ ...printer, model }])),
);
const useStatus = (nozzle_rack: ReturnType<typeof slot>[], state = 'IDLE') => server.use(
  http.get('/api/v1/printers/:id/status', () => HttpResponse.json({ ...baseStatus, state, nozzle_rack })),
);

beforeEach(() => {
  usePrinter('H3C');
  useStatus([slot(0, 1), slot(16, 0), slot(18, 2)]);
  server.use(http.get('/api/v1/queue/', () => HttpResponse.json([])));
});

describe('PrintersPage manual nozzle controls', () => {
  it('offers H3C Dock for the mounted slot and requires confirmation', async () => {
    const user = userEvent.setup();
    let posted = false;
    server.use(http.post('/api/v1/printers/:id/nozzle-exchange', () => {
      posted = true;
      return HttpResponse.json({ status: 'published', sequence_id: '1', message: 'not confirmed' }, { status: 202 });
    }));
    render(<PrintersPage />);
    const trigger = await screen.findByRole('button', { name: 'Nozzle rack slot 2 details and controls' });
    expect(trigger.querySelector('[data-rack-mounted="true"]')).toBeInTheDocument();
    await user.click(trigger);
    const dock = await screen.findByRole('button', { name: 'Dock' });
    expect(dock).toBeEnabled();
    await user.click(dock);
    expect(await screen.findByText('Move nozzle?')).toBeInTheDocument();
    expect(posted).toBe(false);
  });

  it('allows H3C Exchange with another tool mounted', async () => {
    render(<PrintersPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Nozzle rack slot 1 details and controls' }));
    expect(await screen.findByRole('button', { name: 'Exchange' })).toBeEnabled();
  });

  it('offers H3C Dock after a Fetch is confirmed and telemetry updates', async () => {
    let rack = [slot(16, 0), slot(17, 1), slot(18, 2)];
    let request: unknown;
    server.use(
      http.get('/api/v1/printers/:id/status', () => HttpResponse.json({ ...baseStatus, nozzle_rack: rack })),
      http.post('/api/v1/printers/:id/nozzle-exchange', async ({ request: req }) => {
        request = await req.json();
        rack = [slot(0, 1), slot(16, 0), slot(18, 2)];
        return HttpResponse.json({ status: 'published', sequence_id: '1', message: 'sent' }, { status: 202 });
      }),
    );
    const user = userEvent.setup();
    render(<PrintersPage />);
    const trigger = await screen.findByRole('button', { name: 'Nozzle rack slot 2 details and controls' });
    await user.click(trigger);
    await user.click(await screen.findByRole('button', { name: 'Fetch' }));
    expect(await screen.findByText('Move nozzle?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Fetch' }));
    await waitFor(() => expect(request).toMatchObject({ position: 2, action: 'fetch' }));
    await waitFor(() => expect(screen.queryByText('Move nozzle?')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Nozzle rack slot 2 details and controls' }).querySelector('[data-rack-mounted="true"]')).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Nozzle rack slot 2 details and controls' }));
    expect(await screen.findByRole('button', { name: 'Dock' })).toBeEnabled();
  });

  it('offers H2C Exchange and Dock for a synthetic missing empty slot', async () => {
    usePrinter('H2C');
    useStatus([slot(0, 0), slot(16, 0)]);
    const user = userEvent.setup();
    render(<PrintersPage />);
    await user.click(await screen.findByRole('button', { name: 'Nozzle rack slot 1 details and controls' }));
    expect(await screen.findByRole('button', { name: 'Exchange' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Nozzle rack slot 1 details and controls' }));
    await user.click(screen.getByRole('button', { name: 'Nozzle rack slot 2 details and controls' }));
    expect(await screen.findByRole('button', { name: 'Dock' })).toBeEnabled();
  });

  it.each([
    { model: 'H3C', label: 'Fetch', rack: [slot(16, 0), slot(17, 1)] },
    { model: 'H3C', label: 'Exchange', rack: [slot(0, 0), slot(17, 1)] },
    { model: 'H3C', label: 'Dock', rack: [slot(0, 1), slot(16, 0)] },
    { model: 'H2C', label: 'Fetch', rack: [slot(16, 0), slot(17, 1)] },
    { model: 'H2C', label: 'Exchange', rack: [slot(0, 0), slot(17, 1)] },
    { model: 'H2C', label: 'Dock', rack: [slot(0, 0), slot(16, 0)] },
  ])('uses predicted state after $model $label publication despite stale polling', async ({ model, label, rack }) => {
    usePrinter(model);
    useStatus(rack);
    server.use(http.post('/api/v1/printers/:id/nozzle-exchange', () =>
      HttpResponse.json({ status: 'published', sequence_id: '1', message: 'Command published; printer acceptance and completion are not confirmed' }, { status: 202 }),
    ));
    const user = userEvent.setup();
    render(<PrintersPage />);
    const name = 'Nozzle rack slot 2 details and controls';
    await user.click(await screen.findByRole('button', { name }));
    await user.click(await screen.findByRole('button', { name: label }));
    await user.click(screen.getByRole('button', { name: label }));
    await waitFor(() => expect(screen.queryByText('Move nozzle?')).not.toBeInTheDocument());
    expect(screen.getByText('Command published; printer acceptance and completion are not confirmed')).toBeInTheDocument();
    const current = screen.getByRole('button', { name });
    if (model === 'H3C' && label !== 'Dock') expect(current.querySelector('[data-rack-mounted="true"]')).toBeInTheDocument();
    if (model === 'H3C' && label === 'Dock') expect(current.querySelector('[data-rack-mounted="true"]')).not.toBeInTheDocument();
    await user.click(current);
    const next = label === 'Dock' ? 'Fetch' : 'Dock';
    expect(await screen.findByRole('button', { name: next })).toBeEnabled();
  });

  it('queues Dock then Fetch and Exchange against prediction without new telemetry', async () => {
    useStatus([slot(0, 1), slot(16, 0), slot(18, 2)]);
    const requests: unknown[] = [];
    server.use(http.post('/api/v1/printers/:id/nozzle-exchange', async ({ request }) => {
      requests.push(await request.json());
      return HttpResponse.json({ status: 'published', sequence_id: String(requests.length), message: 'sent' }, { status: 202 });
    }));
    const user = userEvent.setup();
    render(<PrintersPage />);
    async function move(position: number, label: string) {
      await user.click(await screen.findByRole('button', { name: `Nozzle rack slot ${position} details and controls` }));
      await user.click(await screen.findByRole('button', { name: label }));
      const confirm = screen.getByRole('button', { name: label });
      expect(confirm).toBeEnabled();
      await user.click(confirm);
      await waitFor(() => expect(screen.queryByText('Move nozzle?')).not.toBeInTheDocument());
    }
    await move(2, 'Dock');
    await move(2, 'Fetch');
    await move(3, 'Exchange');
    expect(requests).toEqual([
      { position: 2, action: 'dock' },
      { position: 2, action: 'fetch' },
      { position: 3, action: 'fetch' },
    ]);
    expect(screen.getByRole('button', { name: 'Nozzle rack slot 3 details and controls' }).querySelector('[data-rack-mounted="true"]')).toBeInTheDocument();
  });

  it('updates the query cache on publication and a later status update replaces it', async () => {
    const rack = [slot(0, 1), slot(16, 0), slot(18, 2)];
    useStatus(rack);
    server.use(http.post('/api/v1/printers/:id/nozzle-exchange', () =>
      HttpResponse.json({ status: 'published', sequence_id: '1', message: 'sent' }, { status: 202 }),
    ));
    let client: QueryClient | undefined;
    function CaptureClient() {
      client = useQueryClient();
      return null;
    }
    const user = userEvent.setup();
    render(<><CaptureClient /><PrintersPage /></>);
    await user.click(await screen.findByRole('button', { name: 'Nozzle rack slot 2 details and controls' }));
    await user.click(await screen.findByRole('button', { name: 'Dock' }));
    await user.click(screen.getByRole('button', { name: 'Dock' }));
    await waitFor(() => expect(screen.queryByText('Move nozzle?')).not.toBeInTheDocument());
    const cached = client!.getQueryData<PrinterStatus>(['printerStatus', printer.id])!;
    expect(cached.nozzle_rack.some((entry) => entry.id === 0)).toBe(false);
    expect(cached.nozzle_rack.some((entry) => entry.id === 17)).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Nozzle rack slot 2 details and controls' }));
    expect(await screen.findByRole('button', { name: 'Fetch' })).toBeEnabled();

    // Same merge performed by useWebSocket for a printer_status message.
    act(() => client!.setQueryData<PrinterStatus>(['printerStatus', printer.id], (old) => old && ({ ...old, nozzle_rack: rack })));
    await waitFor(() => expect(client!.getQueryData<PrinterStatus>(['printerStatus', printer.id])!.nozzle_rack).toEqual(rack));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Nozzle rack slot 2 details and controls' }).querySelector('[data-rack-mounted="true"]')).toBeInTheDocument());
  });

  it('does not predict when the publication fails', async () => {
    useStatus([slot(16, 0), slot(17, 1)]);
    server.use(http.post('/api/v1/printers/:id/nozzle-exchange', () =>
      HttpResponse.json({ detail: 'Rejected' }, { status: 409 }),
    ));
    const user = userEvent.setup();
    render(<PrintersPage />);
    await user.click(await screen.findByRole('button', { name: 'Nozzle rack slot 2 details and controls' }));
    await user.click(await screen.findByRole('button', { name: 'Fetch' }));
    await user.click(screen.getByRole('button', { name: 'Fetch' }));
    expect(await screen.findByText('Rejected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nozzle rack slot 2 details and controls' }).querySelector('[data-rack-mounted]')).not.toBeInTheDocument();
  });

  it.each(['RUNNING', 'PAUSE'])('shows the jog tooltip on a disabled Fetch button in %s without an explanatory paragraph', async (state) => {
    useStatus([slot(16, 0), slot(17, 1)], state);
    const user = userEvent.setup();
    render(<PrintersPage />);
    await user.click(await screen.findByRole('button', { name: 'Nozzle rack slot 1 details and controls' }));
    const fetch = await screen.findByRole('button', { name: 'Fetch' });
    expect(fetch).toBeDisabled();
    expect(fetch).toHaveClass('disabled:opacity-50');
    expect(fetch).toHaveAttribute('title', 'Disabled while printing');
    expect(screen.queryByText(/Nozzle movement is unavailable/)).not.toBeInTheDocument();
    expect(screen.queryByText('Disabled while printing')).not.toBeInTheDocument();
  });

  it.each(['H2C', 'H3C'])('greys out %s occupied and empty slot actions while printing', async (model) => {
    usePrinter(model);
    useStatus([slot(0, 1), slot(16, 0)], 'RUNNING');
    const user = userEvent.setup();
    render(<PrintersPage />);
    await user.click(await screen.findByRole('button', { name: 'Nozzle rack slot 1 details and controls' }));
    const exchange = await screen.findByRole('button', { name: 'Exchange' });
    expect(exchange).toBeDisabled();
    expect(exchange).toHaveClass('disabled:opacity-50');
    await user.click(screen.getByRole('button', { name: 'Nozzle rack slot 1 details and controls' }));
    await user.click(screen.getByRole('button', { name: 'Nozzle rack slot 2 details and controls' }));
    expect(await screen.findByRole('button', { name: 'Dock' })).toBeDisabled();
  });
});
