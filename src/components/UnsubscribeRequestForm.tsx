'use client'

import { useState, useTransition } from 'react'
import { MailX } from 'lucide-react'
import { Button, Input, useToast } from '@/ui'
import { requestUnsubscribeAction } from '@/app/actions'

// Asks for a personal unsubscribe link. Submitting never unsubscribes anyone
// by itself — only the link mailed to the address does.
export function UnsubscribeRequestForm() {
  const [email, setEmail] = useState('')
  const [pending, startTransition] = useTransition()
  const toast = useToast()

  function submit(e: React.FormEvent) {
    e.preventDefault()
    startTransition(async () => {
      const res = await requestUnsubscribeAction({ email })
      if (res.ok) {
        toast({ message: res.message ?? 'Check your inbox.', tone: 'success' })
        setEmail('')
      } else {
        toast({ message: res.error ?? 'Could not send the link.', tone: 'error' })
      }
    })
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <Input
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder="you@example.com"
        aria-label="Email address"
        maxLength={254}
        required
        disabled={pending}
      />
      <Button type="submit" loading={pending} className="w-full sm:w-auto">
        <MailX className="h-4 w-4" />
        Email me an unsubscribe link
      </Button>
    </form>
  )
}
