import { FunctionsHttpError } from '@supabase/supabase-js'
import { supabase } from './supabase'

/*
 * Support-desk operations. Each one calls the `staff-desk` edge function with the
 * staff member's own session (supabase.functions.invoke attaches it); the function
 * verifies that session and the caller's staff_permissions row, and decides which
 * categories and tickets they may touch. This app holds no service key and no
 * privileged IPC any more.
 */

async function errorMessage(error: unknown): Promise<string> {
  if (error instanceof FunctionsHttpError) {
    const body = await error.context.json().catch(() => null)
    if (body?.error) return String(body.error)
  }
  return error instanceof Error ? error.message : String(error)
}

async function call<T>(fn: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(fn, { body })
  if (error) throw new Error(await errorMessage(error))
  return data as T
}

export const staffApi = {
  async getPermissions(): Promise<any | null> {
    const { permissions } = await call<{ permissions: any | null }>('staff-desk', {
      action: 'get-permissions'
    })
    return permissions
  },

  /** Tickets in every category the server says this staff member may access. */
  async listTickets(): Promise<any[]> {
    const { tickets } = await call<{ tickets: any[] }>('staff-desk', { action: 'list-tickets' })
    return tickets
  },

  async getTicketMessages(ticketId: string): Promise<any[]> {
    const { messages } = await call<{ messages: any[] }>('staff-desk', {
      action: 'get-ticket-messages',
      ticketId
    })
    return messages
  },

  /** The sender is taken from the session on the server, not passed here. */
  sendTicketReply(opts: { ticketId: string; message: string }): Promise<{ success: boolean }> {
    return call('staff-desk', { action: 'send-reply', ...opts })
  },

  updateTicket(opts: {
    ticketId: string
    status?: string
    assignedStaffEmail?: string | null
    resolvedByEmail?: string | null
  }): Promise<{ success: boolean }> {
    return call('staff-desk', { action: 'update-ticket', ...opts })
  },

  deleteTicket(ticketId: string): Promise<{ success: boolean }> {
    return call('staff-desk', { action: 'delete-ticket', ticketId })
  },

  /** Emails the ticket's own customer (the server looks the address up). */
  notifyTicketEmail(opts: {
    ticketId: string
    subject: string
    replyText: string
    isClosedOrResolved?: boolean
  }): Promise<{ success: boolean }> {
    return call('send-ticket-reply', {
      ticketId: opts.ticketId,
      subject: opts.subject.slice(0, 200),
      replyText: opts.replyText,
      ...(opts.isClosedOrResolved ? { isClosedOrResolved: true } : {})
    })
  }
}
