import { MailX } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle, PageHeader } from '@/ui'
import { UnsubscribeRequestForm } from '@/components/UnsubscribeRequestForm'

// Where the digest's Unsubscribe link lands. The digest is one Bcc message to
// the whole list, so that link cannot identify who clicked it; the subscriber
// proves the address is theirs by receiving a personal link at it.
export default function UnsubscribePage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Unsubscribe"
        description="Stop receiving the TripleQ Daily Maily."
      />
      <Card className="max-w-md">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <MailX className="h-4 w-4" />
            Which address?
          </CardTitle>
          <CardDescription>
            Enter the address you subscribed with and we'll email it a one-click unsubscribe link.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <UnsubscribeRequestForm />
        </CardContent>
      </Card>
    </div>
  )
}
