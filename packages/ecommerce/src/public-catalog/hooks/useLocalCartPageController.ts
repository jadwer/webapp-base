'use client'

/**
 * LOCAL CART PAGE CONTROLLER (headless)
 *
 * Motor de la pagina de carrito: items/totales del carrito local, modal de
 * cotizacion (con login diferido via /cart?action=quote), generacion de
 * cotizacion (sync a API + POST /quotes/from-cart) y paso a checkout (sync
 * + redireccion), incluyendo el auto-proceso de action=quote/checkout al
 * volver del login.
 *
 * Extraido de LocalCartPage (rediseno 2026-08) con el mismo criterio
 * motor/piel del catalogo: el LocalCartPage clasico lo consume tal cual y
 * las pieles por tenant construyen su presentacion encima. Es el camino del
 * dinero: la logica vive UNA sola vez.
 */

import { useState, useEffect, useRef, useCallback } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useLocalCart } from './useLocalCart'
import { isPendingPriceItem } from '../utils/pendingPrice'
import { readVisitorAttribution } from '../attribution'
import { useAuth } from '@lwm/auth'
import { toast } from '@lwm/ui'
import { quoteServices as quoteServiceModule } from '@lwm/sales'
// Auto-import del package (mismo patron que el LocalCartPage original):
// permite a los tests mockear '@lwm/ecommerce' completo.
import { shoppingCartService, CartSyncAuthError, cartQuotePdfService } from '@lwm/ecommerce'
import { quoteRequestErrorMessage, type GuestQuoteRequest } from '../services/cartQuotePdfService'
import { EMPTY_GUEST_QUOTE, guestQuoteProblem } from '../components/GuestQuoteRequestFields'

export interface LocalCartPageControllerOptions {
  checkoutUrl?: string
  onCheckout?: () => void
  /** Cotizacion creada desde el carrito (el cliente la manda a su analitica). */
  onQuoteCreated?: (quoteId: string) => void
  /** Cotizacion sin registro generada (folio si el backend lo devolvio). */
  onGuestQuoteCreated?: (folio: string | null) => void
  /** El visitante con sesion paso del carrito al pago. */
  onBeginCheckout?: () => void
}

export function useLocalCartPageController({
  checkoutUrl = '/checkout',
  onCheckout,
  onQuoteCreated,
  onGuestQuoteCreated,
  onBeginCheckout,
}: LocalCartPageControllerOptions = {}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { isAuthenticated, isLoading: authLoading } = useAuth()
  const [isRequestingQuote, setIsRequestingQuote] = useState(false)
  const [isSyncingToCheckout, setIsSyncingToCheckout] = useState(false)
  const [showQuoteModal, setShowQuoteModal] = useState(false)
  const [quoteNote, setQuoteNote] = useState('')
  // Cotizar sin registro (junta 2026-11-12, J2)
  const [showGuestQuoteModal, setShowGuestQuoteModal] = useState(false)
  const [guestQuote, setGuestQuote] = useState<GuestQuoteRequest>(EMPTY_GUEST_QUOTE)
  const [guestQuoteError, setGuestQuoteError] = useState<string | null>(null)
  const hasProcessedPendingQuote = useRef(false)
  const hasProcessedCheckout = useRef(false)

  const cart = useLocalCart()
  const { items, isInitialized, clearCart } = cart

  // P2 granel: lineas con precio sujeto a cotizacion. Mientras haya alguna
  // no se puede pagar en linea (el backend tambien lo rechaza con 422);
  // la cotizacion sigue disponible.
  const pendingPriceItems = items.filter(isPendingPriceItem)
  const canCheckout = pendingPriceItems.length === 0
  const checkoutBlockedReason = canCheckout
    ? null
    : `Tu carrito tiene ${pendingPriceItems.length === 1 ? 'un producto' : `${pendingPriceItems.length} productos`} con precio sujeto a cotización (${pendingPriceItems.map(i => i.name).join(', ')}). Solicita una cotización o quítalos del carrito para pagar en línea.`

  // action=quote: autenticado reabre el modal (retorno del login o boton
  // Cotizar de la ficha); anonimo descarga directo el PDF informativo
  // (cambio 2026-09, el carrito publico no requiere registro).
  useEffect(() => {
    const action = searchParams.get('action')
    if (
      action === 'quote' &&
      !authLoading &&
      isInitialized &&
      items.length > 0 &&
      !hasProcessedPendingQuote.current &&
      !isRequestingQuote
    ) {
      hasProcessedPendingQuote.current = true
      const timer = setTimeout(() => {
        if (isAuthenticated) {
          setShowQuoteModal(true)
        } else {
          handleOpenQuoteModal()
        }
        router.replace('/cart')
      }, 500)
      return () => clearTimeout(timer)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, isAuthenticated, authLoading, isInitialized, items.length, isRequestingQuote])

  const handleOpenQuoteModal = useCallback(async () => {
    if (items.length === 0) {
      toast.error('El carrito está vacío')
      return
    }
    if (!isAuthenticated) {
      // Junta 2026-11-12 (J2): sin registro, el visitante deja nombre, correo,
      // empresa y a quien va dirigida; la cotizacion nace con folio y ventas
      // la recibe. Reemplaza al PDF informativo sin folio.
      setGuestQuoteError(null)
      setShowGuestQuoteModal(true)
      return
    }
    setShowQuoteModal(true)
  }, [items, isAuthenticated])

  const handleSubmitGuestQuote = useCallback(async () => {
    const problem = guestQuoteProblem(guestQuote)
    if (problem) {
      setGuestQuoteError(problem)
      return
    }
    setGuestQuoteError(null)
    setIsRequestingQuote(true)
    try {
      const folio = await cartQuotePdfService.requestFormalQuote(guestQuote, items)
      setShowGuestQuoteModal(false)
      onGuestQuoteCreated?.(folio ?? null)
      toast.success(folio ? `Cotización ${folio} descargada. Ventas ya la recibió y te contactará.` : 'Cotización descargada. Ventas ya la recibió y te contactará.')
    } catch (error) {
      setGuestQuoteError(await quoteRequestErrorMessage(error, 'No se pudo generar la cotización. Intenta de nuevo en unos minutos.'))
    } finally {
      setIsRequestingQuote(false)
    }
  }, [guestQuote, items, onGuestQuoteCreated])

  // POST /quotes/from-cart (sync previo del carrito local a la API)
  const handleRequestQuote = useCallback(async () => {
    if (items.length === 0) {
      toast.error('El carrito está vacío')
      return
    }
    if (!isAuthenticated) {
      sessionStorage.setItem('pendingQuoteCart', JSON.stringify(items))
      toast.info('Inicia sesión para generar una cotización')
      router.push('/auth/login?redirect=' + encodeURIComponent('/cart?action=quote'))
      return
    }

    setIsRequestingQuote(true)
    try {
      const apiCart = await shoppingCartService.localSync.syncLocalCartToAPI(items)
      const response = await quoteServiceModule.quotes.createFromCart({
        shopping_cart_id: parseInt(apiCart.id),
        notes: quoteNote.trim() || undefined,
        attribution: readVisitorAttribution(),
      })
      clearCart()
      setShowQuoteModal(false)
      setQuoteNote('')
      toast.success('Cotización generada')
      onQuoteCreated?.(String(response.data.id))
      // Pedido cliente 2026-09: el PDF se descarga de inmediato; si la
      // descarga falla, la cotizacion ya existe y queda en my-quotes.
      try {
        await quoteServiceModule.quotes.downloadPdf(String(response.data.id))
      } catch (pdfError) {
        console.error('Quote created but PDF download failed:', pdfError)
        toast.info('La cotización se creó; descarga el PDF desde Mis cotizaciones')
      }
      router.push(`/dashboard/my-quotes/${response.data.id}`)
    } catch (error) {
      console.error('Error requesting quote:', error)
      toast.error('Error al procesar la solicitud de cotización')
    } finally {
      setIsRequestingQuote(false)
    }
  }, [items, isAuthenticated, quoteNote, clearCart, router, onQuoteCreated])

  const handleProceedToCheckout = useCallback(async () => {
    if (items.length === 0) {
      toast.error('El carrito está vacío')
      return
    }
    if (checkoutBlockedReason) {
      toast.error(checkoutBlockedReason)
      return
    }
    setIsSyncingToCheckout(true)
    try {
      if (!isAuthenticated) {
        toast.info('Inicia sesión para proceder al pago')
        router.push('/auth/login?redirect=' + encodeURIComponent('/cart?action=checkout'))
        return
      }
      toast.info('Preparando tu carrito...')
      const apiCart = await shoppingCartService.localSync.syncLocalCartToAPI(items)
      shoppingCartService.localSync.saveCartIdForCheckout(apiCart.id)
      toast.success('¡Carrito listo!')
      onBeginCheckout?.()
      // NO limpiar el carrito local aqui: se limpia al confirmar la orden.
      if (onCheckout) onCheckout()
      else router.push(checkoutUrl)
    } catch (error) {
      if (error instanceof CartSyncAuthError) {
        toast.error('Tu sesión expiró. Inicia sesión de nuevo para continuar.')
        router.push('/auth/login?redirect=' + encodeURIComponent('/cart?action=checkout'))
        return
      }
      toast.error('Error al preparar el carrito. Por favor intenta de nuevo.')
      setIsSyncingToCheckout(false)
    }
  }, [items, isAuthenticated, onCheckout, onBeginCheckout, checkoutUrl, router, checkoutBlockedReason])

  // Auto-checkout al volver del login (action=checkout)
  useEffect(() => {
    const action = searchParams.get('action')
    if (
      action === 'checkout' &&
      isAuthenticated &&
      !authLoading &&
      isInitialized &&
      items.length > 0 &&
      !hasProcessedCheckout.current &&
      !isSyncingToCheckout
    ) {
      hasProcessedCheckout.current = true
      router.replace('/cart')
      handleProceedToCheckout()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, isAuthenticated, authLoading, isInitialized, items.length])

  return {
    // Carrito local completo (items, totals, updateQuantity, removeFromCart...)
    ...cart,
    // P2 granel: pago en linea bloqueado por productos sujetos a cotizacion
    pendingPriceItems,
    canCheckout,
    checkoutBlockedReason,
    // Sesion
    isAuthenticated,
    authLoading,
    // Estado del flujo
    isRequestingQuote,
    isSyncingToCheckout,
    showQuoteModal,
    setShowQuoteModal,
    quoteNote,
    setQuoteNote,
    showGuestQuoteModal,
    setShowGuestQuoteModal,
    guestQuote,
    setGuestQuote,
    guestQuoteError,
    // Acciones
    handleSubmitGuestQuote,
    handleOpenQuoteModal,
    handleRequestQuote,
    handleProceedToCheckout,
  }
}

export type LocalCartPageController = ReturnType<typeof useLocalCartPageController>
