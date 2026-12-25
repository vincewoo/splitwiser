import { addExpenseWithGuest, createGroup, createUser, makeGroupPublic } from './support/api';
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
        await page.getByLabel('Email address').fill(`robert.${Date.now()}.${test.info().project.name}@example.com`);
        await page.getByLabel('Password', { exact: true }).fill('correct-horse-9');
        await page.getByRole('button', { name: /^(register|create|sign up)/i }).click();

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

test.describe('Turning a share link on and off', () => {
    test('a member turns the link on, then off, and the old link stops working', async ({ page, signIn, pageHealth, usable }) => {
        const owner = await createUser('Olive Owner');
        const group = await createGroup(owner, 'Beach House', { guests: ['Bob'] });
        await signIn(owner, `/groups/${group.id}`);

        await page.getByRole('button', { name: 'Share', exact: true }).click();
        const sheet = page.getByRole('dialog', { name: 'Share group' });
        await sheet.getByRole('button', { name: 'Turn on share link' }).click();
        const field = sheet.getByRole('textbox', { name: 'Share link' });
        const link = await field.inputValue();
        await usable();

        await sheet.getByRole('button', { name: 'Turn off share link' }).click();
        await usable();
        await sheet.getByRole('button', { name: 'Turn it off' }).click();
        await expect(sheet.getByText(/no longer opens this group/)).toBeVisible();

        // Sharing again gives a different link; the old one stays dead.
        await sheet.getByRole('button', { name: 'Turn on share link' }).click();
        await expect(field).toBeVisible();
        expect(await field.inputValue()).not.toBe(link);

        pageHealth.allowConsoleError(/404/);
        await page.goto(link);
        await expect(page.getByRole('heading', { name: "This link isn't working" })).toBeVisible();
    });
});
