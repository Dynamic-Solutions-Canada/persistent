/**
 * Terms of service at `/terms`. Public, like the privacy policy: directories that
 * list Persistent (the ChatGPT plugin directory, Google Connected Apps) require a
 * terms URL that resolves without a session, so App.tsx routes it ahead of the
 * sign-in gate as well as inside the app shell.
 *
 * Legal text is canonical English and deliberately not translated (see
 * docs/localization.md), the same as the privacy policy.
 */
import Stack from '@mui/joy/Stack'
import Box from '@mui/joy/Box'
import Typography from '@mui/joy/Typography'
import Link from '@mui/joy/Link'

const CONTACT_EMAIL = 'contact@dynamic-solutions.ca'

const LAST_UPDATED = '30 December 2026'

function Section({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <Box>
      <Typography level="title-md" sx={{ mb: 0.5 }}>
        {title}
      </Typography>
      <Stack spacing={1}>{children}</Stack>
    </Box>
  )
}

export function TermsPage() {
  return (
    <Box sx={{ maxWidth: 720, mx: 'auto', px: 2, py: 4 }}>
      <Stack spacing={3}>
        <Box>
          <Typography level="h2">Terms of service</Typography>
          <Typography level="body-xs">Last updated {LAST_UPDATED}</Typography>
        </Box>

        <Typography level="body-sm">
          These terms cover your use of Persistent: the web app at
          persistent-reminders.app, the Android, Windows and Linux apps, and the
          connection that lets AI assistants work with your reminders.
          Persistent is provided by Dynamic Solutions. By creating an account or
          using Persistent, you agree to these terms. Our{' '}
          <Link href="/privacy">privacy policy</Link> explains what we store and
          why.
        </Typography>

        <Section title="Your account">
          <Typography level="body-sm">
            You sign in with an emailed code, a passkey or Google. Keep access
            to your email address and devices secure, since anyone who can use
            them can use your account. You must be at least 13 to use
            Persistent. You can delete your account at any time from Settings
            &gt; Account.
          </Typography>
        </Section>

        <Section title="Your reminders">
          <Typography level="body-sm">
            What you write in Persistent stays yours. You give us permission to
            store it, show it to you and the people you share it with, and send
            it in notifications and the emails you set up, only as needed to run
            the service. Don&apos;t use Persistent to store anything you are not
            allowed to, or to send unwanted email to others through escalation
            or sharing.
          </Typography>
        </Section>

        <Section title="Not a safety or medical device">
          <Typography level="body-sm">
            Persistent tries hard to make sure you see your reminders, but
            whether a notification or alarm reaches you depends on your device,
            its operating system, its settings and your network, which we do not
            control. Persistent is not a medical device and does not give
            medical advice. Do not rely on it as the only safeguard for
            medication, health, safety or anything else where a missed reminder
            could cause harm.
          </Typography>
        </Section>

        <Section title="AI assistants">
          <Typography level="body-sm">
            If you connect an AI assistant such as Claude, Gemini or ChatGPT, it
            acts on your behalf within the permissions you approved: it can read
            and change every reminder you can, including ones shared with other
            people, who will see those changes. ChatGPT has no access to
            medication reminders. You are responsible for what you ask it to do.
            The assistant is provided by another company under its own terms,
            and it can make mistakes, so check important changes. You can
            disconnect it at any time in Settings &gt; Account.
          </Typography>
        </Section>

        <Section title="Acceptable use">
          <Typography level="body-sm">
            Don&apos;t try to break, overload or get around the security of
            Persistent, access other people&apos;s accounts or data, or use it
            for anything unlawful. We may suspend or close an account that does.
          </Typography>
        </Section>

        <Section title="Changes and availability">
          <Typography level="body-sm">
            Persistent is free to use. We may change, pause or stop features or
            the service as a whole. We will try to give notice of major changes,
            and you can download your data at any time from Settings &gt;
            Account.
          </Typography>
        </Section>

        <Section title="No warranty">
          <Typography level="body-sm">
            Persistent is provided &quot;as is&quot;, without warranties of any
            kind, to the extent the law allows. To the extent the law allows,
            Dynamic Solutions is not liable for indirect or consequential
            losses, or for any loss caused by a reminder that was missed, late
            or wrong. Nothing in these terms limits rights you have under
            consumer protection law that cannot be waived.
          </Typography>
        </Section>

        <Section title="Changes to these terms">
          <Typography level="body-sm">
            We may update these terms. The date at the top shows the latest
            version, and continuing to use Persistent after a change means you
            accept it.
          </Typography>
        </Section>

        <Section title="Law">
          <Typography level="body-sm">
            These terms are governed by the laws of the Province of Ontario and
            the federal laws of Canada that apply there.
          </Typography>
        </Section>

        <Section title="Contact">
          <Typography level="body-sm">
            Questions about these terms:{' '}
            <Link href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</Link>.
          </Typography>
        </Section>
      </Stack>
    </Box>
  )
}
