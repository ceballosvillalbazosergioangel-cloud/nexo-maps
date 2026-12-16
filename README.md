# NEXO Maps

App pública de rutas estilo NEXO: calcula rutas punto A → B con paradas en
transporte público (Metro y Metrobús CDMX), caminando o en auto, con tiempos,
precios por tramo y total, horarios de salida/llegada, paso a paso, brújula,
giroscopio (heading-up) y modo **Iniciar viaje** con maniobras y velocímetro.

Proyecto independiente de NEXO (fidelidad). Sin domicilios personales en el código.

## Cuenta y privacidad
- Registro/inicio de sesión con correo y contraseña (Firebase Auth).
- Rutas guardadas, lugares favoritos, tarifas e historial viven por usuario en
  Firestore (`nexoMapsUsers/{uid}/...`) con reglas que solo permiten a cada
  quien leer/escribir lo suyo (ver `firestore.rules`).
- Sin Firebase configurado, la app funciona en modo local en el navegador.

## Activar Firebase
1. Crea un proyecto Firebase nuevo (p. ej. `nexo-maps`) en la consola.
2. Activa Authentication → Correo/contraseña y Cloud Firestore.
3. Publica `firestore.rules`.
4. Pega la configuración web en `js/firebase-config.js`.
5. Agrega el dominio de GitHub Pages en Authentication → Dominios autorizados.

## Datos
- Mapa y buscador: OpenStreetMap / Nominatim. Ruteo por calles: OSRM.
- Estaciones Metro/Metrobús: datos abiertos de la CDMX (Atlas SGIRPC).
- Tiempos y precios son estimados.

## Publicar
GitHub Pages desde la rama `main`, carpeta raíz. PWA instalable.
