import { NextResponse, type NextRequest } from 'next/server'
import { ATTR_FIRST_COOKIE, ATTR_MAX_AGE_SECONDS, attributionCookies } from '@lwm/ecommerce/attribution'

/**
 * Atribucion de campañas, fase 0 (08-12-2026): guarda de donde llega la visita
 * (UTM, identificadores de clic, referrer) para ligarlo a la cotizacion.
 *
 * Las cookies las escribe el servidor y no un script: Safari recorta a 7 dias
 * (24 horas si la URL trae gclid o fbclid) las que escribe JavaScript, y aqui
 * hacen falta los 90 dias de la ventana de conversion.
 */
export function middleware(request: NextRequest) {
  const response = NextResponse.next()
  const headers = request.headers
  // Solo navegaciones de documento: ni precargas ni la navegacion interna de Next.
  if (request.method !== 'GET' || headers.has('rsc') || headers.has('next-router-prefetch') || headers.get('purpose') === 'prefetch') {
    return response
  }

  try {
    const cookies = attributionCookies({
      pathAndSearch: request.nextUrl.pathname + request.nextUrl.search,
      referrer: headers.get('referer'),
      userAgent: headers.get('user-agent'),
      host: headers.get('x-forwarded-host') ?? headers.get('host'),
      hasFirstTouch: request.cookies.has(ATTR_FIRST_COOKIE),
    })
    for (const cookie of cookies) {
      response.cookies.set(cookie.name, cookie.value, {
        maxAge: ATTR_MAX_AGE_SECONDS,
        path: '/',
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        // Legible por el sitio: el carrito la manda junto con la cotizacion.
        httpOnly: false,
      })
    }
  } catch {
    // La medicion nunca rompe la pagina.
  }

  return response
}

export const config = {
  // Sitio publico: fuera el panel, la API, los archivos de Next y todo lo que tenga extension.
  matcher: ['/((?!api|_next|dashboard|auth|.*\\..*).*)'],
}
