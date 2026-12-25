import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ReceiptScanner from '../ReceiptScanner';

// A long receipt photographed in parts. The capture screen always offered
// this, but a second scan used to replace the first one's lines.

vi.mock('../utils/imageCompression', () => ({ compressImage: vi.fn(async (file: File) => file) }));
vi.mock('../contexts/SyncContext', () => ({ useSync: () => ({ isOnline: true }) }));

type Line = { description: string; price: number };
const response = (
    items: Line[],
    path: string,
    { tax = null, tip = null, total = null }: Partial<Record<'tax' | 'tip' | 'total', number | null>> = {}
) => ({
    ok: true,
    json: async () => ({
        items: items.map(item => ({ ...item, quantity: 1 })),
        tax, tip, total,
        receipt_image_path: path,
    }),
});

const burger = { description: 'Burger', price: 1500 };
const fries = { description: 'Fries', price: 500 };
const salad = { description: 'Salad', price: 1200 };

const fetchMock = vi.fn();
const button = (name: RegExp | string) => screen.getByRole('button', { name });

const startScan = () => {
    const input = document.querySelector('input[type="file"][accept*="application/pdf"]') as HTMLInputElement;
    Object.defineProperty(input, 'files', {
        configurable: true,
        value: [new File(['a'], 'part.png', { type: 'image/png' })],
    });
    fireEvent.change(input);
    fireEvent.click(button('Read this receipt'));
};
const reviewed = () =>
    waitFor(() => expect(screen.getByText('Does this look right?')).toBeInTheDocument(), { timeout: 4000 });
const scan = async (result: ReturnType<typeof response>) => {
    fetchMock.mockResolvedValueOnce(result);
    startScan();
    await reviewed();
};
const confirm = () => fireEvent.click(button(/who had what/i));

const setup = (existing?: React.ComponentProps<typeof ReceiptScanner>['existing']) => {
    const onItemsDetected = vi.fn();
    render(<ReceiptScanner onItemsDetected={onItemsDetected} onClose={vi.fn()} existing={existing} />);
    return onItemsDetected;
};

describe('ReceiptScanner, a receipt in parts', () => {
    beforeEach(() => {
        fetchMock.mockReset();
        vi.stubGlobal('fetch', fetchMock);
        localStorage.setItem('token', 'test-token');
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        localStorage.clear();
    });

    it('adds the second part to the first and takes the totals from it', async () => {
        const done = setup();
        await scan(response([burger, fries], '/1.jpg'));
        fireEvent.click(button('Scan another part'));
        await scan(response([salad], '/2.jpg', { tax: 320, total: 3520 }));

        expect(screen.getByText('3 items')).toBeInTheDocument();
        expect(screen.queryByText(/the receipt total/)).not.toBeInTheDocument();
        confirm();
        expect(done).toHaveBeenCalledWith([burger, fries, salad], '/2.jpg', 320, null, 3520, false);
    });

    it('retaking the second part keeps the first', async () => {
        const done = setup();
        await scan(response([burger], '/1.jpg'));
        fireEvent.click(button('Scan another part'));
        await scan(response([{ description: 'Blurry', price: 1 }], '/2.jpg', { tax: 999 }));
        fireEvent.click(button('Retake'));
        await scan(response([salad], '/3.jpg'));

        confirm();
        // The discarded photo's tax went with it.
        expect(done).toHaveBeenCalledWith([burger, salad], '/1.jpg', null, null, null, false);
    });

    it('goes back to the review untouched when there is no next part', async () => {
        const done = setup();
        await scan(response([burger, fries], '/1.jpg'));
        fireEvent.change(screen.getByLabelText('Tip'), { target: { value: '4.00' } });
        fireEvent.click(button('Scan another part'));
        fireEvent.click(button('Back to 2 items'));

        expect(screen.getByLabelText('Tip')).toHaveValue(4);
        confirm();
        expect(done).toHaveBeenCalledWith([burger, fries], '/1.jpg', null, 400, null, false);
    });

    it('ignores a cancelled scan that answers late', async () => {
        const done = setup();
        await scan(response([burger], '/1.jpg'));
        fireEvent.click(button('Scan another part'));

        let answer: (value: unknown) => void = () => {};
        fetchMock.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
        startScan();
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
        fireEvent.click(button('Cancel'));
        fireEvent.click(button('Back to 1 item'));
        answer(response([salad], '/2.jpg', { tax: 320, total: 9999 }));
        await new Promise(resolve => setTimeout(resolve, 20));

        confirm();
        expect(done).toHaveBeenCalledWith([burger], '/1.jpg', null, null, null, false);
    });

    it('points out lines both photos caught, and removes them on request', async () => {
        const done = setup();
        await scan(response([burger, fries], '/1.jpg'));
        fireEvent.click(button('Scan another part'));
        await scan(response([fries, salad], '/2.jpg', { total: 3200 }));

        expect(screen.getByText('1 line may be in both photos')).toBeInTheDocument();
        fireEvent.click(button('Remove the repeat'));
        expect(screen.queryByText(/both photos/)).not.toBeInTheDocument();
        confirm();
        expect(done.mock.calls[0][0]).toEqual([burger, fries, salad]);
    });

    it('keeps a repeat that was really ordered twice', async () => {
        const done = setup();
        await scan(response([fries], '/1.jpg'));
        fireEvent.click(button('Scan another part'));
        await scan(response([fries], '/2.jpg'));

        fireEvent.click(button('Keep it'));
        confirm();
        expect(done.mock.calls[0][0]).toEqual([fries, fries]);
    });

    it('accepts a last part that holds only the totals, but not a first one', async () => {
        const done = setup();
        fetchMock.mockResolvedValueOnce(response([], '/0.jpg', { total: 1820 }));
        startScan();
        await waitFor(() => expect(screen.getByText(/No items detected/)).toBeInTheDocument());

        await scan(response([burger], '/1.jpg'));
        fireEvent.click(button('Scan another part'));
        await scan(response([], '/2.jpg', { tax: 320, total: 1820 }));
        confirm();
        expect(done).toHaveBeenCalledWith([burger], '/2.jpg', 320, null, 1820, false);
    });

    describe('scanning into a bill that has lines', () => {
        const existing = { items: [burger, fries], tax: null, tip: 300, total: null, receiptPath: '/1.jpg' };

        it('adds to them, counting them against the total', async () => {
            const done = setup(existing);
            expect(screen.getByRole('radio', { name: 'Add to the 2 items' })).toBeChecked();
            await scan(response([salad], '/2.jpg', { tax: 320, total: 3820 }));

            expect(screen.getByText('Already added (2 items)')).toBeInTheDocument();
            expect(screen.queryByText(/the receipt total/)).not.toBeInTheDocument();
            confirm();
            // Only the new line: the caller still holds the others.
            expect(done).toHaveBeenCalledWith([salad], '/2.jpg', 320, 300, 3820, true);
        });

        it('starts over when asked, dropping the old amounts too', async () => {
            const done = setup(existing);
            fireEvent.click(screen.getByRole('radio', { name: 'Start over' }));
            await scan(response([salad], '/2.jpg'));
            confirm();
            expect(done).toHaveBeenCalledWith([salad], '/2.jpg', null, null, null, false);
        });
    });
});
