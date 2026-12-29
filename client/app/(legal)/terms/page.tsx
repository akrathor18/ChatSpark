import LegalDocument, { type Section } from "../LegalDocument"

const sections: Section[] = [
  [
    "acceptance",
    "Acceptance",
    "By accessing or using ChatSpark, you agree to these terms. If you do not agree, please discontinue use."
  ],
  [
    "account-terms",
    "Your account",
    "Provide accurate registration information. Protect your password, connected sign-in accounts, and devices. Contact us if you believe someone else has accessed your account."
  ],
  [
    "acceptable-use",
    "Acceptable use",
    "Use ChatSpark for lawful communication. Do not harass others, send spam, distribute malicious code, interfere with service operation, or attempt unauthorized access to accounts, infrastructure, or private conversations."
  ],
  [
    "intellectual-property",
    "Content and licensing",
    "You retain ownership of your messages and code. Share only material you have permission to share. You grant ChatSpark a limited license to store, process, transmit, and display that content to operate the service for you and your intended recipients.",
    "The project README identifies the repository license as ISC. Third-party dependencies remain subject to their respective licenses. Sharing a snippet in a conversation does not place it under the repository license."
  ],
  [
    "offline",
    "Offline use and delivery",
    "Offline snapshots and queued sending are awaiting production rollout and acceptance testing. A snapshot can be stale. Queuing a message means it is stored locally for a later attempt. Reconnection, valid authorization, and server confirmation are needed to establish delivery. Session expiry or local data loss can leave a message undelivered."
  ],
  [
    "service-availability",
    "Availability and maintenance",
    "ChatSpark is provided as available. Maintenance, connectivity problems, and provider outages can interrupt access or delay delivery. We do not promise uninterrupted operation or a delivery deadline."
  ],
  [
    "termination",
    "Suspension and termination",
    "You may stop using ChatSpark or request account deletion. We may suspend or terminate access for violations of these terms or misuse that threatens users or service security. See the Privacy Policy for how account deletion affects conversation history."
  ],
  [
    "disclaimers",
    "Limitation of liability",
    "To the extent permitted by applicable law, ChatSpark and its operators disclaim liability for indirect, incidental, special, consequential, or punitive damages arising from use of the service, including loss of data or profits. This limitation applies only where the law permits it."
  ],
  [
    "contact",
    "Changes and contact",
    "We may revise these terms and publish updates here. Continued use after changes are published constitutes acceptance of the revised terms. Direct questions about these terms to the project maintainer."
  ]
]

export default function Page() {
  return <LegalDocument intro="The terms that apply when you use ChatSpark to message someone or share code." sections={sections}/>
}
