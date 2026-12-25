/**
 * Seeding through the real API.
 *
 * Specs build the state they need here rather than clicking through it, so each
 * test drives only the journey it is about, and a regression in "create a
 * group" fails the group test instead of every test that happens to need one.
 */
import { API_URL } from './env';

export interface SeededUser {
    id: number;
    email: string;
    name: string;
    password: string;
    accessToken: string;
    refreshToken: string;
}

export interface SeededGroup {
    id: number;
    name: string;
    default_currency: string;
    share_link_id: string | null;
}

export interface SeededTab {
    id: number;
    name: string;
    share_token: string;
    items: { id: number; description: string; price: number }[];
}

let counter = 0;

/** An email no other test (or earlier run against a reused server) has used. */
function uniqueEmail(name: string): string {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
    counter += 1;
    return `${slug}.${Date.now().toString(36)}.${process.pid}.${counter}@example.com`;
}

async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    token?: string,
): Promise<T> {
    const res = await fetch(`${API_URL}${path}`, {
        method,
        headers: {
            'content-type': 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) {
        throw new Error(`Seeding failed: ${method} ${path} → ${res.status} ${text}`);
    }
    return (text ? JSON.parse(text) : null) as T;
}

export async function createUser(name: string, password = 'correct-horse-9'): Promise<SeededUser> {
    const email = uniqueEmail(name);
    const tokens = await call<{ access_token: string; refresh_token: string }>(
        'POST', '/register', { email, password, full_name: name },
    );
    const me = await call<{ id: number }>('GET', '/users/me', undefined, tokens.access_token);
    return {
        id: me.id,
        email,
        name,
        password,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
    };
}

export async function createGroup(
    owner: SeededUser,
    name: string,
    opts: { currency?: string; members?: SeededUser[]; guests?: string[] } = {},
): Promise<SeededGroup & { guestIds: Record<string, number> }> {
    const group = await call<SeededGroup>(
        'POST', '/groups', { name, default_currency: opts.currency ?? 'USD' }, owner.accessToken,
    );
    for (const member of opts.members ?? []) {
        await call('POST', `/groups/${group.id}/members`, { email: member.email }, owner.accessToken);
    }
    const guestIds: Record<string, number> = {};
    for (const guest of opts.guests ?? []) {
        const created = await call<{ id: number }>(
            'POST', `/groups/${group.id}/guests`, { name: guest }, owner.accessToken,
        );
        guestIds[guest] = created.id;
    }
    return { ...group, guestIds };
}

/** A direct friendship, which a non-group expense between two people needs. */
export async function befriend(a: SeededUser, b: SeededUser): Promise<void> {
    await call('POST', '/friends', { email: b.email }, a.accessToken);
}

/** An equal split between `payer` and `others`, amount in cents. */
export async function addEqualExpense(
    payer: SeededUser,
    groupId: number | null,
    description: string,
    amountCents: number,
    others: SeededUser[],
): Promise<{ id: number }> {
    const people = [payer, ...others];
    const base = Math.floor(amountCents / people.length);
    const remainder = amountCents - base * people.length;
    return call('POST', '/expenses', {
        description,
        amount: amountCents,
        currency: 'USD',
        date: new Date().toISOString().slice(0, 10),
        payer_id: payer.id,
        group_id: groupId,
        split_type: 'EQUAL',
        splits: people.map((p, i) => ({
            user_id: p.id,
            amount_owed: base + (i < remainder ? 1 : 0),
        })),
    }, payer.accessToken);
}

/** Rent paid by `payer` and split evenly with `other`, first added today. */
export async function addMonthlyRent(
    payer: SeededUser, groupId: number, amountCents: number, other: SeededUser,
): Promise<{ id: number }> {
    return call('POST', '/recurring', {
        description: 'Rent',
        amount: amountCents,
        currency: 'USD',
        date: new Date().toISOString().slice(0, 10),
        payer_id: payer.id,
        group_id: groupId,
        split_type: 'EQUAL',
        splits: [payer, other].map(p => ({ user_id: p.id, amount_owed: amountCents / 2 })),
        frequency: 'monthly',
    }, payer.accessToken);
}

export async function makeGroupPublic(owner: SeededUser, groupId: number): Promise<string> {
    const res = await call<{ share_link_id: string }>(
        'POST', `/groups/${groupId}/share`, undefined, owner.accessToken,
    );
    return res.share_link_id;
}

export async function openTab(
    host: SeededUser,
    name: string,
    items: { description: string; price: number }[],
    amounts: { tax?: number; tip?: number } = {},
): Promise<SeededTab> {
    const tax = amounts.tax ?? 0;
    const tip = amounts.tip ?? 0;
    const total = items.reduce((sum, i) => sum + i.price, 0) + tax + tip;
    return call('POST', '/tabs', { name, currency: 'USD', tax, tip, total, items }, host.accessToken);
}

export async function getTab(host: SeededUser, tabId: number): Promise<Omit<SeededTab, 'items'> & {
    status: 'open' | 'closed';
    participants: { display_name: string }[];
    items: { id: number; description: string; price: number; claimed_by: number[] }[];
}> {
    return call('GET', `/tabs/${tabId}`, undefined, host.accessToken);
}

/** Every expense in a group, as the server has it. */
export async function getGroupExpenses(user: SeededUser, groupId: number): Promise<{
    description: string;
    amount: number;
    kind: string;
    split_type: string;
    splits: { user_name: string; amount_owed: number }[];
}[]> {
    return call('GET', `/groups/${groupId}/expenses`, undefined, user.accessToken);
}

/** Who owes what for one expense, by name, in cents. */
export async function getShares(user: SeededUser, groupId: number, description: string) {
    const expense = (await getGroupExpenses(user, groupId)).find(e => e.description === description);
    return Object.fromEntries((expense?.splits ?? []).map(s => [s.user_name, s.amount_owed]));
}

/** Where the link in the last password reset email to this address points. */
export async function getResetPath(email: string): Promise<string> {
    const { path } = await call<{ path: string }>(
        'GET', `/e2e/reset-link?email=${encodeURIComponent(email)}`,
    );
    return path;
}

/** An equal split of a bill between its payer and one guest, amount in cents. */
export async function addExpenseWithGuest(
    payer: SeededUser, groupId: number, description: string, amountCents: number, guestId: number,
): Promise<void> {
    const half = amountCents / 2;
    await call('POST', '/expenses', {
        description,
        amount: amountCents,
        currency: 'USD',
        date: new Date().toISOString().slice(0, 10),
        payer_id: payer.id,
        group_id: groupId,
        split_type: 'EQUAL',
        splits: [
            { user_id: payer.id, amount_owed: half, is_guest: false },
            { user_id: guestId, amount_owed: half, is_guest: true },
        ],
    }, payer.accessToken);
}

export async function deleteGroup(owner: SeededUser, groupId: number): Promise<void> {
    await call('DELETE', `/groups/${groupId}`, undefined, owner.accessToken);
}
