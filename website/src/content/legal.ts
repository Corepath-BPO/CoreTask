/*
 * The privacy policy and the terms, as data, for the same reason site.ts holds
 * the rest of the copy: one place to change a sentence.
 *
 * Both describe what CoreTask does today — what it stores, where, and which
 * other companies touch it — and claim nothing else. When that changes (a new
 * provider, analytics on this site, a paid plan), change it here and move
 * `updated` forward.
 */

import { site } from './site';

export const operator = 'Corepath BPO';

export type LegalSection = {
  heading: string;
  /** Paragraphs, in order. */
  body?: readonly string[];
  /** A list after the paragraphs. */
  items?: readonly string[];
};

export type LegalDocument = {
  slug: 'privacy' | 'terms';
  title: string;
  description: string;
  /** ISO date the text last changed. */
  updated: string;
  intro: readonly string[];
  sections: readonly LegalSection[];
};

export const privacy: LegalDocument = {
  slug: 'privacy',
  title: 'Privacy Policy',
  description:
    'What CoreTask collects, why, where it is kept, who else handles it, and how to have it corrected or deleted.',
  updated: '2026-12-11',
  intro: [
    `CoreTask is project management and ticketing software operated by ${operator} ("we", "us"). This policy covers this website, ${site.url.replace('https://', '')}, and the CoreTask app at ${site.appUrl.replace('https://', '')}.`,
    'It says what we collect, what we use it for, where it is stored, and what you can ask us to do with it. We have tried to write it so that it can be read.',
  ],
  sections: [
    {
      heading: 'What we collect',
      body: ['We collect what is needed to run the app, and nothing to sell or advertise with.'],
      items: [
        'Account details: your name, e-mail address and, if you sign in with a password, a salted hash of it. We never store the password itself. If you add them, your profile picture, pronouns, job title and department.',
        'Workspace content: the projects, tasks, tickets, comments, files, forms, goals, rules and other work you and your team put into CoreTask.',
        'Activity: a record of who changed what and when inside a workspace, which is part of the product, and sign-in and security events on your account.',
        'Technical logs: the address your request came from, the browser it came with, and the time, kept so we can secure the service and work out what went wrong when something does.',
        'What you send us: the e-mails you write to our addresses.',
      ],
    },
    {
      heading: 'What we use it for',
      items: [
        'To provide CoreTask: signing you in, showing your workspace, notifying you about work you follow, and running the rules your workspace sets up.',
        'To send e-mail the app has to send: invitations, address confirmation, password resets and notifications you have not turned off.',
        'To keep the service secure and working, and to investigate faults and abuse.',
        'To answer you when you write to us.',
      ],
      body: [
        'We do not sell personal information, we do not show advertising, and we do not use your workspace content to train AI models.',
      ],
    },
    {
      heading: 'Cookies and tracking',
      body: [
        'This website sets no cookies and runs no analytics or advertising trackers.',
        'The app uses one cookie, to keep you signed in. It cannot be read by scripts and is sent only over an encrypted connection. The app also keeps a few preferences, such as your theme, in your browser’s local storage. There is nothing to consent to and nothing to opt out of, because none of it follows you anywhere else.',
      ],
    },
    {
      heading: 'Who else handles it',
      body: [
        'We use a small number of providers to run CoreTask. Each handles your information only to provide its service to us.',
      ],
      items: [
        'Hostinger hosts the servers that run the app and its database.',
        'Cloudflare stores uploaded files and answers for our domain name.',
        'Microsoft sends the app’s e-mail and hosts our mailboxes.',
        'Anthropic processes the content of a task when a workspace uses the AI steps in a rule. Workspaces that do not use those steps send it nothing.',
        'Services your workspace chooses to connect — such as Slack, Asana, or signing in with Google or Microsoft — receive what that connection needs, under their own terms.',
      ],
    },
    {
      heading: 'Where it is kept and for how long',
      body: [
        'Your information may be stored and processed in countries other than your own, including the United States and wherever the providers above operate.',
        'We keep account and workspace content for as long as the account or workspace exists. Deleting a workspace or an account removes its content from the live service; copies in backups are overwritten on their normal cycle, within about 30 days. Technical logs are kept for a shorter time.',
      ],
    },
    {
      heading: 'How it is protected',
      items: [
        'Connections to the website and the app are encrypted in transit.',
        'Passwords are stored only as salted hashes, and two-factor sign-in is available.',
        'Files are private, and are served through links that expire after a short time.',
        'Access inside a workspace follows the roles and project membership its administrators set.',
      ],
      body: [
        'No system is perfectly secure. If we learn of a breach that affects your information, we will tell you and anyone else we are required to tell.',
      ],
    },
    {
      heading: 'Your choices and rights',
      body: [
        `You can correct your profile in the app, and delete your account from its settings. You can also write to ${site.officialEmail} to ask for a copy of your personal information, to have it corrected or deleted, or to object to how we use it. Depending on where you live, the law may give you further rights; we will honour them.`,
        'If your account belongs to a workspace run by your employer or another organisation, that organisation decides what happens to the workspace’s content, and requests about that content are best sent to its administrators first.',
      ],
    },
    {
      heading: 'Children',
      body: [
        'CoreTask is a tool for work. It is not directed at children, and we do not knowingly collect information from anyone under 16.',
      ],
    },
    {
      heading: 'Changes to this policy',
      body: [
        'When this policy changes, the new version is published here with a new date. If a change matters to how your information is used, we will tell account holders by e-mail before it takes effect.',
      ],
    },
    {
      heading: 'Contact',
      body: [
        `Questions about privacy, and requests under this policy: ${site.officialEmail}. Help with the product: ${site.supportEmail}.`,
      ],
    },
  ],
};

export const terms: LegalDocument = {
  slug: 'terms',
  title: 'Terms of Service',
  description: 'The agreement between you and Corepath BPO for using CoreTask during early access.',
  updated: '2026-12-11',
  intro: [
    `These terms are the agreement between you and ${operator} ("we", "us") for using CoreTask, the project management and ticketing software at ${site.appUrl.replace('https://', '')}. By creating an account or using CoreTask, you agree to them. If you use CoreTask for an organisation, you agree on its behalf and confirm you are allowed to.`,
  ],
  sections: [
    {
      heading: 'Early access',
      body: [
        'CoreTask is in early access. Features may change, be added or be removed, and the service may be interrupted. We will try to tell you before a change that affects your work, but early access comes without a commitment to uptime or to any particular feature.',
      ],
    },
    {
      heading: 'Your account',
      items: [
        'Give accurate information when you register, and keep your sign-in details to yourself.',
        'You are responsible for what happens under your account. Tell us promptly if you think someone else has used it.',
        'You must be old enough to enter into a contract where you live, and at least 16.',
      ],
    },
    {
      heading: 'Workspaces and their administrators',
      body: [
        'A workspace is controlled by its owner and administrators. They decide who is invited, what each person may see and do, and what happens to the workspace’s content, including deleting it. If you join someone else’s workspace, the work you add there is under their control.',
      ],
    },
    {
      heading: 'Your content',
      body: [
        'What you and your team put into CoreTask stays yours. You give us permission to store, copy, transmit and display it only as needed to run the service for you — which includes backups, and passing it to the services you choose to connect.',
        'You are responsible for your content: that you have the right to put it there, and that it breaks no law and no one else’s rights.',
      ],
    },
    {
      heading: 'Acceptable use',
      body: ['Do not use CoreTask to:'],
      items: [
        'break the law, or infringe or misuse someone else’s rights or information;',
        'send spam, malware or anything meant to deceive or harm;',
        'get into accounts, workspaces or systems you have not been given access to, or test our defences without our written agreement;',
        'overload or disrupt the service, or get around its limits;',
        'copy, resell or reverse engineer the service, except where the law says you may.',
      ],
    },
    {
      heading: 'Connected services and AI',
      body: [
        'CoreTask can connect to other services, such as Slack, Asana, e-mail and sign-in providers. Those services are run by other companies under their own terms, and we are not responsible for them.',
        'Rules can include AI steps. Their output can be wrong; you decide whether and how to rely on it, and you are responsible for the changes a rule you set up makes.',
      ],
    },
    {
      heading: 'Fees',
      body: [
        'Early access is offered without charge. If we introduce paid plans, we will publish the prices and tell you beforehand, and nothing will be charged without your agreement.',
      ],
    },
    {
      heading: 'Our software and name',
      body: [
        'CoreTask, its software, design and name belong to us and our licensors. These terms give you the right to use the service, not ownership of any of it. If you send us feedback, we may use it without owing you anything.',
      ],
    },
    {
      heading: 'Ending and suspension',
      body: [
        'You can stop using CoreTask and delete your account at any time. We may suspend or end access if these terms are broken, if we must by law, or if continuing would put the service or other people at risk; where we reasonably can, we will warn you first and give you the chance to export your work.',
      ],
    },
    {
      heading: 'No warranty',
      body: [
        'CoreTask is provided “as is” and “as available”. To the extent the law allows, we make no warranties, express or implied, including that the service will be uninterrupted, error-free or fit for a particular purpose. Keep your own copies of anything you cannot afford to lose; a project’s tasks can be exported from the app.',
      ],
    },
    {
      heading: 'Limit of liability',
      body: [
        'To the extent the law allows, we are not liable for indirect, incidental, special or consequential loss, or for lost profits, revenue or data, arising from your use of CoreTask. Our total liability for any claim connected with the service is limited to what you paid us for it in the twelve months before the claim, or one hundred US dollars if that is more.',
        'Nothing in these terms limits liability that cannot be limited by law.',
      ],
    },
    {
      heading: 'Changes to these terms',
      body: [
        'We may change these terms as CoreTask develops. The new version is published here with a new date, and we will tell account holders by e-mail before a change that matters takes effect. Using CoreTask after that means you accept the new terms.',
      ],
    },
    {
      heading: 'General',
      body: [
        'If part of these terms cannot be enforced, the rest still applies. Our not enforcing a term is not a waiver of it. These terms, with the Privacy Policy, are the whole agreement between us about CoreTask.',
      ],
    },
    {
      heading: 'Contact',
      body: [`Questions about these terms: ${site.officialEmail}.`],
    },
  ],
};
