import { addExpenseWithGuest, createGroup, createUser, getSignupPath, makeGroupPublic } from './support/api';
import { pickSegment, showGroupSection } from './support/app';
import { expect, test } from './support/fixtures';

/** Bob, a guest, owes the owner $20 in a group anyone with the link can see. */
async function sharedGroup() {
    const owner = await createUser('Olive Owner');
    const group = await createGroup(owner, 'Beach House', { guests: ['Bob'] });
    await addExpenseWithGuest(owner, group.id, 'Groceries', 4000, group.guestIds.Bob);
    return { group, link: `/share/${await makeGroupPublic(owner, group.id)}` };
}

test.describe('Following a share link', () => {
    test('a guest claims their seat by signing up, and their debt comes with it', async ({ page, usable }) => {
        const { group, link } = await sharedGroup();
        await page.goto(link);
        await expect(page.getByRole('heading', { name: 'Beach House' })).toBeVisible();
        await pickSegment(page.getByRole('radiogroup', { name: 'Group section' }), 'People');
        await usable();
        await page.getByRole('button', { name: /Bob.*that's me/ }).click();

        await page.getByLabel('Full name').fill('Robert Real');
        const email = `robert.${Date.now()}.${test.info().project.name}@example.com`;
        await page.getByLabel('Email address').fill(email);
        await page.getByLabel('Password', { exact: true }).fill('correct-horse-9');
        await page.getByRole('button', { name: /^(register|create|sign up)/i }).click();
        await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
        await page.goto(await getSignupPath(email));
        await page.getByRole('button', { name: 'Confirm and sign in' }).click();

        // Straight into the group, as a member, holding what Bob owed.
        await expect(page).toHaveURL(`/groups/${group.id}`);
        await showGroupSection(page, 'Balances');
        await expect(page.getByText(/−\$20\.00/).first()).toBeVisible();
        await showGroupSection(page, 'People');
        await expect(page.getByRole('button', { name: 'Manage You' })).toBeVisible();
        await expect(page.getByRole('button', { name: /Manage Bob/ })).toHaveCount(0);
    });

    test('somebody with an account joins, and the link then opens the real group', async ({ page, signIn }) => {
        const { group, link } = await sharedGroup();
        const joiner = await createUser('Jo Joiner');
        await signIn(joiner, link);
        await page.getByRole('button', { name: 'Join this group' }).click();
        await expect(page).toHaveURL(`/groups/${group.id}`);

        await page.goto(link);
        await expect(page).toHaveURL(`/groups/${group.id}`);
    });

    test('a link that is wrong or turned off says so', async ({ page, pageHealth, usable }) => {
        pageHealth.allowConsoleError(/404/);
        await page.goto('/share/not-a-real-link');
        await expect(page.getByRole('heading', { name: "This link isn't working" })).toBeVisible();
        await usable();
    });
});
