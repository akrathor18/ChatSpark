import LegalDocument, { type Section } from "../LegalDocument"

const sections: Section[] = [
  [
    "account",
    "Account and profile",
    "When you register, ChatSpark stores your name and email address. Email sign-in uses a password hash. Google and GitHub sign-in use the provider’s account identifier to associate your identity with ChatSpark.",
    "Your username, display name, bio, and avatar help other people identify you. Updating a username can leave a record of earlier usernames."
  ],
  [
    "messages",
    "Messages and connections",
    "ChatSpark processes your messages, including any code snippets you share, with sender and conversation identifiers, timestamps, replies, and message status. Live connections also carry information used for typing, presence, and read receipts."
  ],
  [
    "security",
    "How messages are protected",
    "The production service uses HTTPS/TLS for connections. The backend encrypts stored message content with AES-256-GCM and decrypts it to serve authorized participants. The server can read message content. Identifiers, timestamps, and delivery metadata are separate from encrypted message text."
  ],
  [
    "storage",
    "Cookies and browser storage",
    "Authentication cookies maintain sign-in. The application session cookie is HTTP-only. Browser storage also records sign-in transitions and local access restrictions so tabs can detect logout and account changes."
  ],
  [
    "offline",
    "Offline storage and delivery",
    "The following offline features are implemented and awaiting production rollout and acceptance testing.",
    "If you choose to save a snapshot, ChatSpark encrypts up to 50 recent messages in IndexedDB. Access requires the original verified session and an in-memory key. It expires within 24 hours or when the session expires, whichever comes first. Closing or reloading the document loses the key. An offline view may omit recent edits or withdrawals.",
    "The separate outbox stores encrypted outgoing content and queue metadata in IndexedDB. When the app reconnects and refreshes chat access, it automatically attempts delivery under the originating account and session. A blocked conversation, expired session, or unavailable key can prevent delivery."
  ],
  [
    "logout",
    "Logout and device cleanup",
    "Logout or account replacement locks private access and requests cleanup of that account’s retired local storage partition. Offline logout can lock the browser before the server confirms sign-out. Local access denial and physical removal of stored records are separate steps."
  ],
  [
    "providers",
    "Service providers",
    "The production configuration uses Vercel for the web application, Render for backend services, and MongoDB Atlas for database storage. Cloudinary handles profile images and Brevo handles account email. Google or GitHub participates in authentication when you choose that provider."
  ],
  [
    "retention",
    "Retention and account deletion",
    "Messages are stored so participants can retrieve their conversation history. You can request account deletion in settings. In the active database, a successful deletion removes the user, their sent messages, and their direct conversations, including messages from the other participant in those conversations.",
    "Avatar removal is attempted separately. Deletion from the active database does not establish when copies in backups, provider systems, or recipients’ own records disappear."
  ],
  [
    "contact",
    "Your choices and contact",
    "You can edit your profile, block other users, and adjust online visibility and read receipts in settings. For privacy questions or help with a deletion request, contact the project maintainer."
  ]
]

export default function Page() {
  return <LegalDocument privacy intro="How ChatSpark handles your account, conversations, and the information stored on your device." sections={sections}/>
}
