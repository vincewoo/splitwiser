/**
 * FAQ content for the Help page.
 *
 * Lifted out of the page component: it is prose with no behaviour, and mixing
 * it into the JSX made the actual layout impossible to read or restyle.
 *
 * Button and screen names are quoted exactly as the app shows them, so a
 * renamed control needs its mention here renamed too.
 */
import { CURRENCIES, formatCurrencyDisplay } from '../utils/currencyHelpers';

export interface FAQSection {
    id: string;
    title: string;
    icon: string;
    items: {
        question: string;
        answer: string | string[];
    }[];
}

export const FAQ_SECTIONS: FAQSection[] = [
    {
        id: 'start',
        title: 'Getting started',
        icon: '👋',
        items: [
            {
                question: 'How do I start splitting expenses?',
                answer: [
                    '1. Open Groups and tap "New group". Give it a name and a currency.',
                    '2. Open the group and add people: "Add" for someone with a Splitwiser account, "Guest" for someone without one. On a phone, both are under People.',
                    '3. Add an expense, choose who paid and who shares it.',
                    '',
                    'Splitwiser keeps track of who owes whom from there.',
                ],
            },
            {
                question: 'Do I need a group?',
                answer: [
                    'No. Leave the group as "No group" when you add an expense to split it directly with friends, or with guests you name on the spot.',
                    '',
                    'Those expenses are listed under "Group-less expenses" at the bottom of Groups. The ones you share with a friend also appear on that friend\'s page under People.',
                ],
            },
            {
                question: 'How do I add a friend?',
                answer: [
                    'Open People, tap "Add someone" and enter their email. They need a Splitwiser account already.',
                    '',
                    'If you share a group with them, you can also tap their name in the group and choose "Send a friend request". Requests waiting for you are in Account settings.',
                ],
            },
        ],
    },
    {
        id: 'expenses',
        title: 'Adding expenses',
        icon: '💰',
        items: [
            {
                question: 'What are the ways to split an expense?',
                answer: [
                    '• Equal: everyone selected pays the same',
                    '• Exact: you type each person\'s amount',
                    '• Percent: you type each person\'s percentage, adding up to 100%',
                    '• Shares: you give each person a number of shares, such as 2 for a couple and 1 for a single person',
                    '• By item: you say who had each line of the bill',
                ],
            },
            {
                question: 'How does splitting by item work?',
                answer: [
                    '1. Choose "By item", or scan a receipt to fill the lines in for you.',
                    '2. Tap the people who had each item. When several people share one, you can split that item equally, by exact amounts, by percentage or by shares.',
                    '3. Enter the tax and tip. They are divided in proportion to what each person ordered.',
                    '',
                    'Example: Alice\'s food is $15, Bob\'s is $10, and tax and tip come to $5. Alice pays $3 of it and Bob pays $2, so Alice\'s share is $18 and Bob\'s is $12.',
                ],
            },
            {
                question: 'How do I record a refund or a returned deposit?',
                answer: [
                    'Use "Money received". It is in the phone\'s + menu, and at the top of the New expense form.',
                    '',
                    'Choose who received the money and who has a share of it. The person holding it then owes the others their shares. It doesn\'t count as spending.',
                ],
            },
            {
                question: 'Who can edit or delete an expense?',
                answer: [
                    'Anyone in the group can edit or delete any of its expenses. An expense with no group can only be changed by the person who added it.',
                    '',
                    'Everyone\'s balances update straight away. Deleting can\'t be undone, and Splitwiser doesn\'t keep a history of changes.',
                ],
            },
            {
                question: 'Can I add notes?',
                answer: 'Yes. Every expense has a Notes field, and everyone who can open the expense can read it.',
            },
        ],
    },
    {
        id: 'receipts',
        title: 'Scanning receipts',
        icon: '🧾',
        items: [
            {
                question: 'How do I scan a receipt?',
                answer: [
                    '1. In the New expense form, tap "Scan".',
                    '2. Take a photo, choose an image or PDF from your library, or paste a picture.',
                    '3. Tap "Read". Splitwiser reads the items, tax, tip and total in one go.',
                    '4. Check the lines, then tap "Next — who had what" and say who had each item.',
                    '',
                    'The receipt is saved with the expense, so you can open it again later.',
                ],
            },
            {
                question: 'What if the scan gets something wrong?',
                answer: [
                    'Tap any line to change its name or price, or to delete it. Tax and tip can be changed too.',
                    '',
                    'If the lines don\'t add up to the printed total, Splitwiser tells you the difference. When the lines come up short, you can add the difference as an item in one tap.',
                    '',
                    'You can also add a missing item after the scan, with "Add item" in the expense form.',
                ],
            },
            {
                question: 'What kinds of receipt can I use?',
                answer: [
                    'JPEG, PNG and WebP images, and PDFs of up to 10 pages, no larger than 10 MB. All the pages of a PDF are read as one receipt.',
                ],
            },
            {
                question: 'How do I scan a long receipt?',
                answer: [
                    'Photograph it in parts:',
                    '',
                    '1. Take a photo of the first part and tap "Read".',
                    '2. Tap "Scan another part", then photograph and read the next one. Repeat until you have the whole receipt.',
                    '3. If a line may be in both photos, Splitwiser points it out so you can remove or keep it.',
                    '',
                    'Scanning again from the expense form also adds to the lines already there. To replace them instead, pick "Start over" before you read the photo.',
                    '',
                    'Only one photo is saved with the bill: the one showing the total, or the first if none does.',
                ],
            },
            {
                question: 'Where does my receipt go?',
                answer: 'To read it, Splitwiser sends the receipt to an outside AI service (OpenAI or Google, depending on how this server is set up). Scanning needs an internet connection.',
            },
        ],
    },
    {
        id: 'tabs',
        title: 'Splitting a bill at the table',
        icon: '🍽️',
        items: [
            {
                question: 'What is a tab?',
                answer: [
                    'A tab is a one-off bill that people claim their own items from, using a link. Nobody needs an account and there is no group to set up.',
                    '',
                    '1. On a phone, tap + and then "Split a bill at the table". On a computer, use "Split a bill" on the Overview page.',
                    '2. Scan the receipt, name the place and set the tip.',
                    '3. Share the link or show the QR code. Each person enters their name and taps what they had.',
                    '4. Tap "Close the tab" when everyone is done.',
                ],
            },
            {
                question: 'What if someone doesn\'t have their phone?',
                answer: 'On a phone, open the tab, tap "Get picks" and choose "Pass the phone round". Each person claims their items on yours.',
            },
            {
                question: 'What happens to items nobody claims?',
                answer: 'They are shared equally between everyone at the table when the tab closes. Tax and tip are divided in proportion to what each person\'s items come to.',
            },
            {
                question: 'What if someone else paid the bill?',
                answer: [
                    'Set who paid from the "Who owes what" view on a phone, or when you close the tab.',
                    '',
                    'If that person isn\'t on Splitwiser, everyone settles with them directly and no balances change. You can add their Venmo username and tick people off as they pay.',
                ],
            },
            {
                question: 'Where does a tab go after it closes?',
                answer: [
                    'It becomes one expense with no group, shared with everyone who claimed while signed in. People without an account are listed on it as guests.',
                    '',
                    'Closed tabs stay under "Past tabs" in Activity. The link stops working 7 days after the tab was opened.',
                ],
            },
        ],
    },
    {
        id: 'groups',
        title: 'Groups and people',
        icon: '👥',
        items: [
            {
                question: 'What\'s the difference between a member and a guest?',
                answer: [
                    'A member has a Splitwiser account and can open the group, add expenses and settle up.',
                    '',
                    'A guest is only a name. You can include guests in expenses and record payments for them, but they can\'t sign in.',
                ],
            },
            {
                question: 'A guest has signed up. How do they keep their history?',
                answer: [
                    '• If they are already in the group, they tap the guest\'s name there and choose "Claim this guest as me".',
                    '• If they are not in the group yet, send them the group\'s share link. Under People, they tap their name and create an account.',
                    '',
                    'If they joined as themselves and the group now has two of them, the person who created the group can tap the guest and use "Merge into an account". Merging can\'t be undone.',
                ],
            },
            {
                question: 'Can a couple settle up as one?',
                answer: [
                    'Yes. Tap one person\'s name in the group and, under Balance, choose who settles up for them. Their balance is added to that person\'s.',
                    '',
                    'Each of them still appears separately on expenses. "Give them their own balance" reverses it.',
                ],
            },
            {
                question: 'Can I share a group with people who aren\'t in it?',
                answer: [
                    'Yes. Tap Share in the group to get a link. Anyone with the link can see the group\'s expenses, balances and people without signing in, but can\'t change anything.',
                    '',
                    'Anyone who is signed in can also use the link to join the group, so only send it to people you trust. The app has no way to switch a link off yet.',
                ],
            },
            {
                question: 'How do I change a group\'s name, icon or currency?',
                answer: 'On a phone, open the group and tap the three dots at the top. This isn\'t available on a computer yet. Only the person who created the group can save changes.',
            },
            {
                question: 'How do I see what a group has spent?',
                answer: [
                    'Open Spending in the group. It shows the group\'s total, each person\'s share and how spending changes over time. Payments and money received are left out.',
                    '',
                    'Spending is what each person used, not what they owe. For that, look at Balances.',
                ],
            },
            {
                question: 'How do I remove someone?',
                answer: [
                    'Tap their name in the group and choose to remove them. Only the person who created the group can remove another member. Anyone in the group can remove a guest.',
                    '',
                    'A guest who is on any expense or payment can\'t be removed, because that would change everyone\'s balances. Take them off those first or, if they have an account now, claim or merge the guest instead.',
                ],
            },
        ],
    },
    {
        id: 'balances',
        title: 'Balances and settling up',
        icon: '⚖️',
        items: [
            {
                question: 'How are balances worked out?',
                answer: [
                    'Whoever pays is owed everyone else\'s share. A positive balance means you\'re owed money, and a negative one means you owe.',
                    '',
                    'Example: Alice pays $30 for lunch, split three ways. Alice is owed $20, and Bob and Charlie owe $10 each.',
                ],
            },
            {
                question: 'How do I settle up?',
                answer: [
                    '1. Tap "Settle up" on the Overview page, in the phone\'s + menu, or inside a group.',
                    '2. You\'ll see the fewest payments that clear everything.',
                    '3. Pay the person however you like, then tap "Mark as paid".',
                    '',
                    'Splitwiser records payments but never moves money itself.',
                ],
            },
            {
                question: 'Can I pay with Venmo?',
                answer: [
                    'Yes, for debts in US dollars. If the other person has added a Venmo username, a Venmo button appears with the amount filled in. Add yours in Account settings so people can pay you.',
                    '',
                    'Splitwiser can\'t tell whether a Venmo payment went through, so you still need to tap "Mark as paid".',
                ],
            },
            {
                question: 'What if the amount paid was different?',
                answer: [
                    'Tap "Different amount…" under the suggested payment and enter what was really paid.',
                    '',
                    '• If it was less, the rest stays outstanding.',
                    '• If it was more, the person who overpaid is owed the extra.',
                ],
            },
            {
                question: 'What if I paid someone the app didn\'t suggest?',
                answer: [
                    'On the Settle up page, tap "Record a payment to someone else…". Inside a group, tap "Someone else…" in the list of payments.',
                    '',
                    'Choose who paid whom and the amount. Guests can be included. The suggested payments are then worked out again.',
                ],
            },
            {
                question: 'Can I check how the balances were calculated?',
                answer: 'Yes. Under a group\'s Balances, tap "Export balance sheet (CSV)". The spreadsheet shows every expense, split and conversion behind the figures. You need to be online.',
            },
        ],
    },
    {
        id: 'currency',
        title: 'Currencies',
        icon: '💱',
        items: [
            {
                question: 'Which currencies can I use?',
                answer: [
                    ...CURRENCIES.map(({ code }) => formatCurrencyDisplay(code)),
                    '',
                    'The currencies you used most recently are listed first when you add an expense.',
                ],
            },
            {
                question: 'How are currencies converted?',
                answer: [
                    'Each expense saves the exchange rate for its own date, so later changes in that rate don\'t alter what an old expense was worth in US dollars. If you change the expense\'s date or currency, the rate is looked up again.',
                    '',
                    'Balances in other currencies are converted through US dollars, so treat them as close estimates. Rates come from Frankfurter, which uses European Central Bank data. If it can\'t be reached, Splitwiser uses approximate built-in rates.',
                ],
            },
            {
                question: 'How do I see balances in one currency?',
                answer: [
                    'In a group, switch Balances between the group\'s currency and "By currency", which lists each one separately.',
                    '',
                    'Totals on the Overview page use your default currency, which you can change in Account settings.',
                ],
            },
            {
                question: 'What\'s the best way to handle a trip abroad?',
                answer: 'Set the group\'s currency to the one you want to settle in, then add each expense in the currency you actually paid. Splitwiser converts everything when you settle up.',
            },
        ],
    },
    {
        id: 'offline',
        title: 'Phones and offline use',
        icon: '📱',
        items: [
            {
                question: 'Can I install Splitwiser on my phone?',
                answer: [
                    'Yes. It installs from your browser, with no app store.',
                    '',
                    '• iPhone or iPad: open Splitwiser in Safari, tap Share, then "Add to Home Screen"',
                    '• Android: open it in Chrome, tap the menu, then "Install app" or "Add to Home screen"',
                    '• Computer: in Chrome or Edge, click the install icon in the address bar',
                ],
            },
            {
                question: 'What works without a connection?',
                answer: [
                    'You can add expenses and create groups, and look at groups and balances you opened recently. An expense added offline shows up in lists and balances once it has been sent.',
                    '',
                    'Wait until you\'re online to edit or delete expenses, scan receipts, use tabs, record payments or export a balance sheet.',
                ],
            },
            {
                question: 'When are my offline changes sent?',
                answer: [
                    'Automatically, once you\'re connected and Splitwiser is open. A bar at the bottom of the screen shows how many changes are waiting.',
                    '',
                    'If a change couldn\'t be saved, the bar offers "Try again" and "Discard". If the connection dropped while an expense was being sent, check that it wasn\'t added twice.',
                ],
            },
            {
                question: 'How do I refresh what I\'m looking at?',
                answer: 'On a phone, pull down from the top of the screen.',
            },
        ],
    },
    {
        id: 'account',
        title: 'Your account',
        icon: '🔒',
        items: [
            {
                question: 'How do I change my password?',
                answer: [
                    'Open Account settings and use the Password section. Your other devices will need to sign in again.',
                    '',
                    'If you\'ve forgotten it, choose "Forgot password?" on the sign-in page. The link we email you works for 1 hour. This is also how to set a password if you\'ve only ever signed in with Google.',
                ],
            },
            {
                question: 'How do I change my email address?',
                answer: [
                    'Edit it in Account settings and save. We send a link to the new address, and the change happens when you open it. The link works for 24 hours.',
                    '',
                    'Your old address gets a message saying the email was changed.',
                ],
            },
            {
                question: 'Will Splitwiser email me about new expenses?',
                answer: 'No. It only emails you about friend requests and about changes to your password or email address. Check Activity to see new expenses.',
            },
            {
                question: 'Who can see my information?',
                answer: [
                    '• Members of a group can see all of its expenses and balances, and each other\'s email addresses.',
                    '• Friends and people in your groups can see your Venmo username, if you\'ve added one. So can anyone with the link to a tab where you paid the bill.',
                    '• Anyone with a group\'s share link can see that group\'s expenses, balances and people\'s names, but not email addresses.',
                ],
            },
            {
                question: 'How do I switch to dark mode?',
                answer: 'On a computer, click the sun or moon at the bottom of the sidebar. On a phone, tap your picture on the Home page and choose "Switch to dark". Splitwiser follows your device\'s setting until you choose.',
            },
        ],
    },
];
