require('dotenv').config();
const express = require('express');
const path = require('path');
const multer = require('multer');
const crypto = require('crypto');
// 🔒 Protección contra consultas masivas
const { rateLimit } = require("express-rate-limit");
const { Pool, types } = require('pg');
const enviosEnProceso = new Set();
const comprasAdminEnProceso = new Set();

// timestamp without time zone (OID 1114)
// Devolver SIEMPRE como texto
types.setTypeParser(1114, value => value);
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const fetch = require('node-fetch');
const moment = require('moment-timezone');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);

const app = express();
app.use(express.json());


/* ==========================================
   🔒 MANTENIMIENTO DURANTE RESET
========================================== */

app.use((req, res, next) => {

    if (process.env.RESET_TOTAL_HABILITADO !== 'SI') {
        return next();
    }

    const ruta = req.path
        .toLowerCase()
        .replace(/\/+$/, '') || '/';

    const lectura = [
        'GET',
        'HEAD',
        'OPTIONS'
    ].includes(req.method);

    const excepciones = [
        '/admin/login',
        '/admin/logout',
        '/reset'
    ];

    if (
        (lectura && !['/campeon', '/bolsa'].includes(ruta)) ||
        (req.method === 'POST' && excepciones.includes(ruta))
    ) {
        return next();
    }

    return res.status(503).json({
        error: 'Sistema en mantenimiento por reinicio de temporada.'
    });

});


app.use((req, res, next) => {
  if (req.path.toLowerCase() === '/admin.html') {
    return res.redirect('/admin');
  }
  next();
});



// ==========================================
// MODO ANUNCIO - PÁGINA PRINCIPAL
// ==========================================

app.get(['/', '/index.html'], async (req, res, next) => {

    res.set('Cache-Control', 'no-store');

    try {

        const { rows } = await pool.query(`
            SELECT activo
            FROM configuracion_anuncio
            WHERE id = 1
        `);

        if (rows[0]?.activo === true) {

            return res.sendFile(

                path.join(
                    __dirname,
                    'public',
                    'anuncio.html'
                ),

                { cacheControl: false }

            );

        }

        return next();

    } catch (error) {

        console.error(
            'Error consultando modo anuncio:',
            error
        );

        return next();

    }

});


app.use(express.static(path.join(__dirname, 'public')));
// ==========================================
// 🖼️ PROXY PARA LOGOS DE EQUIPOS
// ==========================================

app.get("/proxy-logo", async (req, res) => {

    try {

        const url = req.query.url;

        if (!url) {
            return res.status(400).send("Falta la URL del logo");
        }

        const originalURL = new URL(url);

        if (!["http:", "https:"].includes(originalURL.protocol)) {
            return res.status(400).send("URL no válida");
        }

        // ==================================================
        // 1️⃣ URL original
        // 2️⃣ Fallback usando www.thesportsdb.com
        // ==================================================

        const urlsIntentar = [
            originalURL.href
        ];

        if (
            originalURL.hostname === "r2.thesportsdb.com"
        ) {

            const alternativa =
                new URL(originalURL.href);

            alternativa.hostname =
                "www.thesportsdb.com";

            urlsIntentar.push(
                alternativa.href
            );
        }

        let respuesta = null;
        let ultimoError = null;

        for (const logoURL of urlsIntentar) {

            try {

                console.log(
                    "🖼️ Intentando logo:",
                    logoURL
                );

                const r = await fetch(
                    logoURL,
                    {
                        headers: {
                            "User-Agent":
                                "Mozilla/5.0",
                            "Accept":
                                "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8"
                        },
                        redirect: "follow",
                        timeout: 15000
                    }
                );

                if (r.ok) {

                    respuesta = r;

                    console.log(
                        "✅ Logo cargado:",
                        logoURL
                    );

                    break;
                }

                ultimoError =
                    new Error(
                        `HTTP ${r.status} ${r.statusText}`
                    );

                console.log(
                    "⚠️ Respuesta:",
                    r.status,
                    logoURL
                );

            } catch (error) {

                ultimoError = error;

                console.log(
                    "⚠️ Falló:",
                    logoURL,
                    error.message
                );
            }
        }

        // ==================================================
        // ❌ No se pudo cargar
        // ==================================================

        if (!respuesta) {

            console.error(
                "❌ TODOS LOS INTENTOS FALLARON:",
                ultimoError?.message
            );

            return res.status(502).send(
                "No se pudo descargar el logo"
            );
        }

        // ==================================================
        // 📦 Enviar imagen
        // ==================================================

        const contentType =
            respuesta.headers.get(
                "content-type"
            ) || "image/png";

        const buffer =
            await respuesta.buffer();

        res.setHeader(
            "Content-Type",
            contentType
        );

        res.setHeader(
            "Content-Length",
            buffer.length
        );

        res.setHeader(
            "Cache-Control",
            "public, max-age=86400"
        );

        res.setHeader(
            "Access-Control-Allow-Origin",
            "*"
        );

        res.setHeader(
            "Access-Control-Allow-Methods",
            "GET, OPTIONS"
        );

        res.send(buffer);

    } catch (error) {

        console.error(
            "❌ ERROR CRÍTICO PROXY LOGO:",
            error
        );

        res.status(500).send(
            "Error interno del proxy de logos"
        );
    }

});


app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});


// 🔥 DB
const pool = new Pool({
    connectionString: process.env.DATABASE_URL,

    ssl: process.env.DATABASE_URL?.includes("render.com")
        ? { rejectUnauthorized: false }
        : false,

    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 30000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000
});

// ==========================================
// 🛡️ CONTROL DE ERRORES DE POSTGRESQL
// ==========================================

pool.on("error", (error) => {
    console.error(
        "⚠️ Error de conexión PostgreSQL:",
        error.code || "",
        error.message
    );
});


// 🔐 Crear tabla para controlar compras administrativas únicas
async function prepararComprasAdmin() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS compras_admin_unicas (
      identificador_compra UUID PRIMARY KEY,
      jornada INTEGER NOT NULL,
      cantidad INTEGER,
      total NUMERIC(12,2),
      ahorro NUMERIC(12,2),
      estado VARCHAR(20) NOT NULL DEFAULT 'procesando',
      creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}




app.set('trust proxy', 1);

app.use(session({
  store: new PgSession({
    pool,
    createTableIfMissing: true
  }),
  name: 'inge.sid',
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 1000 * 60 * 60 * 4
  }
}));


 // 🔒 PROTEGER TODAS LAS RUTAS ADMINISTRATIVAS
app.use('/admin', (req, res, next) => {

  // Permitir iniciar sesión
  if (req.path === '/login' && req.method === 'POST') {
    return next();
  }

  // Exigir sesión administrativa
  return verificarAdmin(req, res, next);

});


/* ==========================================
   🏆 LIGUILLA EL INGE
   ADMINISTRACIÓN - GRUPO 1
========================================== */

// Consultar participantes y estados de pago
app.get('/admin/liguilla/participantes',
  verificarAdmin,
  async (req, res) => {

    try {
      const resultado = await pool.query(`
        SELECT
          p.id,
          p.folio,
          p.nombre,
          p.telefono,
          p.estado_pago,
          p.creado_en,
          p.aprobado_en,
          CASE
            WHEN c.id IS NOT NULL THEN TRUE
            ELSE FALSE
          END AS tiene_comprobante
        FROM liguilla_participantes p
        LEFT JOIN liguilla_comprobantes c
          ON c.participante_id = p.id
        WHERE p.grupo_id = 1
        ORDER BY p.creado_en ASC, p.id ASC
      `);

      res.set('Cache-Control', 'no-store');

      return res.json({
        ok: true,
        participantes: resultado.rows
      });

    } catch (error) {
      console.error(
        'Error consultando participantes Liguilla:',
        error
      );

      return res.status(500).json({
        ok: false,
        error: 'No se pudieron consultar los participantes.'
      });
    }
  }
);

// Consultar comprobante de un participante
app.get('/admin/liguilla/comprobante/:id',
  verificarAdmin,
  async (req, res) => {

    const id = Number(req.params.id);

    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({
        ok: false,
        error: 'Participante no válido.'
      });
    }

    try {
      const resultado = await pool.query(`
        SELECT
          c.imagen,
          c.tipo_archivo
        FROM liguilla_comprobantes c
        INNER JOIN liguilla_participantes p
          ON p.id = c.participante_id
        WHERE c.participante_id = $1
          AND p.grupo_id = 1
      `, [id]);

      if (!resultado.rows.length) {
        return res.status(404).json({
          ok: false,
          error: 'Comprobante no encontrado.'
        });
      }

      const comprobante = resultado.rows[0];

      res.set({
        'Content-Type': comprobante.tipo_archivo,
        'Content-Disposition': 'inline',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox"
      });

      return res.send(comprobante.imagen);

    } catch (error) {
      console.error(
        'Error consultando comprobante:',
        error
      );

      return res.status(500).json({
        ok: false,
        error: 'No se pudo consultar el comprobante.'
      });
    }
  }
);


/* ==========================================
   🧹 REINICIAR LIGUILLA - GRUPO 1
   SOLO ADMINISTRADOR
========================================== */

app.post(
  "/admin/liguilla/reiniciar",
  verificarAdmin,
  async (req, res) => {

    // Protección contra solicitudes de otros sitios
    const origen = req.get("Origin");

    if (!origen) {
      return res.status(403).json({
        ok: false,
        error: "Origen requerido."
      });
    }

    try {
      if (
        new URL(origen).origin !==
        `${req.protocol}://${req.get("host")}`
      ) {
        return res.status(403).json({
          ok: false,
          error: "Origen no autorizado."
        });
      }
    } catch {
      return res.status(403).json({
        ok: false,
        error: "Origen inválido."
      });
    }

    if (req.body?.confirmacion !== "REINICIAR LIGUILLA") {
      return res.status(400).json({
        ok: false,
        error: "Confirmación incorrecta."
      });
    }

    let client;

    try {
      client = await pool.connect();
      await client.query("BEGIN");

      // Bloquear el grupo durante la operación
      const grupo = await client.query(`
        SELECT id, estado
        FROM liguilla_grupos
        WHERE id = 1
        FOR UPDATE
      `);

      if (!grupo.rows.length) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          ok: false,
          error: "Grupo no encontrado."
        });
      }

      // Evitar borrar una Liguilla finalizada
      if (grupo.rows[0].estado === "finalizado") {
        await client.query("ROLLBACK");

        return res.status(409).json({
          ok: false,
          error: "No se puede reiniciar una Liguilla finalizada."
        });
      }

      // Eliminar historial de pagos de prueba
      await client.query(`
        DELETE FROM liguilla_pagos_auditoria
        WHERE participante_id IN (
          SELECT id
          FROM liguilla_participantes
          WHERE grupo_id = 1
        )
      `);

      // Eliminar comprobantes de prueba
      await client.query(`
        DELETE FROM liguilla_comprobantes
        WHERE participante_id IN (
          SELECT id
          FROM liguilla_participantes
          WHERE grupo_id = 1
        )
      `);

      // Eliminar participantes y asignaciones
      await client.query(`
        DELETE FROM liguilla_participantes
        WHERE grupo_id = 1
      `);

      // Eliminar sorteo anterior
      await client.query(`
        DELETE FROM liguilla_sorteos
        WHERE grupo_id = 1
      `);

      // Preparar el grupo para nuevas inscripciones
      await client.query(`
        UPDATE liguilla_grupos
        SET estado = 'preparacion'
        WHERE id = 1
      `);

      await client.query("COMMIT");

      res.set("Cache-Control", "no-store");

      return res.json({
        ok: true,
        mensaje: "Liguilla reiniciada correctamente.",
        estado: "preparacion"
      });

    } catch (error) {

      if (client) {
        try {
          await client.query("ROLLBACK");
        } catch (e) {
          console.error("Error en rollback:", e);
        }
      }

      console.error("Error reiniciando Liguilla:", error);

      return res.status(500).json({
        ok: false,
        error: "No se pudo reiniciar la Liguilla."
      });

    } finally {
      if (client) client.release();
    }
  }
);


/* ==========================================
   🏆 CONSULTAR RESULTADOS DEL SORTEO
========================================== */

app.get(
  "/admin/liguilla/sorteo",
  verificarAdmin,
  async (req, res) => {

    try {

      const sorteo = await pool.query(`
        SELECT id, realizado_en, algoritmo
        FROM liguilla_sorteos
        WHERE grupo_id = 1
      `);

      res.set("Cache-Control", "no-store");

      if (!sorteo.rows.length) {
        return res.json({
          ok: true,
          realizado: false,
          asignaciones: []
        });
      }

      const resultado = await pool.query(`
        SELECT
          p.id AS participante_id,
          p.folio,
          p.nombre,
          e.id AS equipo_id,
          e.nombre AS equipo,
          e.logo_url
        FROM liguilla_participantes p
        INNER JOIN liguilla_equipos e
          ON e.id = p.equipo_id
         AND e.grupo_id = p.grupo_id
        WHERE p.grupo_id = 1
          AND p.estado_pago = 'aprobado'
        ORDER BY p.id ASC
      `);

      return res.json({
        ok: true,
        realizado: true,
        sorteo_id: sorteo.rows[0].id,
        realizado_en: sorteo.rows[0].realizado_en,
        algoritmo: sorteo.rows[0].algoritmo,
        asignaciones: resultado.rows
      });

    } catch (error) {

      console.error(
        "Error consultando sorteo:",
        error
      );

      return res.status(500).json({
        ok: false,
        error: "No se pudo consultar el sorteo."
      });

    }
  }
);

/* ==========================================
   🎲 SORTEO AUTOMÁTICO - LIGUILLA EL INGE
   GRUPO 1
========================================== */

app.post(
  "/admin/liguilla/sortear",
  verificarAdmin,
  async (req, res) => {

    const origen = req.get("Origin");

    if (origen) {
      try {
        if (
          new URL(origen).origin !==
          `${req.protocol}://${req.get("host")}`
        ) {
          return res.status(403).json({
            ok: false,
            error: "Origen no autorizado."
          });
        }
      } catch {
        return res.status(403).json({
          ok: false,
          error: "Origen inválido."
        });
      }
    }

    let client;

    try {
      client = await pool.connect();
      await client.query("BEGIN");

      // 1. Bloquear el grupo para evitar
      // sorteos y modificaciones simultáneas.

      const grupoResultado = await client.query(`
        SELECT id, estado, cupos
        FROM liguilla_grupos
        WHERE id = 1
        FOR UPDATE
      `);

      if (!grupoResultado.rows.length) {
        await client.query("ROLLBACK");

        return res.status(404).json({
          ok: false,
          error: "Grupo no encontrado."
        });
      }

      const grupo = grupoResultado.rows[0];

      // El sorteo exige cerrar inscripciones.
      if (grupo.estado !== "cerrado") {
        await client.query("ROLLBACK");

        return res.status(409).json({
          ok: false,
          error: "Primero debes cerrar las inscripciones."
        });
      }

      if (Number(grupo.cupos) !== 8) {
        await client.query("ROLLBACK");

        return res.status(409).json({
          ok: false,
          error: "El grupo debe tener exactamente ocho cupos."
        });
      }

      // 2. Impedir repetir el sorteo.

      const sorteoExistente = await client.query(`
        SELECT id
        FROM liguilla_sorteos
        WHERE grupo_id = 1
      `);

      if (sorteoExistente.rows.length) {
        await client.query("ROLLBACK");

        return res.status(409).json({
          ok: false,
          error: "Este grupo ya fue sorteado."
        });
      }

      // 3. Verificar que nadie tenga
      // un equipo asignado previamente.

      const asignacionesExistentes = await client.query(`
        SELECT COUNT(*)::INTEGER AS total
        FROM liguilla_participantes
        WHERE grupo_id = 1
          AND equipo_id IS NOT NULL
      `);

      if (asignacionesExistentes.rows[0].total !== 0) {
        await client.query("ROLLBACK");

        return res.status(409).json({
          ok: false,
          error: "Ya existen asignaciones de equipos."
        });
      }

      // 4. Obtener exactamente ocho
      // participantes aprobados.

      const participantesResultado = await client.query(`
        SELECT id, folio, nombre
        FROM liguilla_participantes
        WHERE grupo_id = 1
          AND estado_pago = 'aprobado'
        ORDER BY id ASC
        FOR UPDATE
      `);

      const participantes = participantesResultado.rows;

      if (participantes.length !== 8) {
        await client.query("ROLLBACK");

        return res.status(409).json({
          ok: false,
          error:
            "Se necesitan exactamente ocho pagos aprobados."
        });
      }

      // 5. Obtener los ocho equipos.

      const equiposResultado = await client.query(`
        SELECT id, nombre, logo_url
        FROM liguilla_equipos
        WHERE grupo_id = 1
        ORDER BY id ASC
        FOR UPDATE
      `);

      const equipos = equiposResultado.rows;

      if (equipos.length !== 8) {
        await client.query("ROLLBACK");

        return res.status(409).json({
          ok: false,
          error:
            "Debes registrar exactamente ocho equipos."
        });
      }

      // 6. Mezclar equipos utilizando
      // aleatoriedad criptográfica.
      // Fisher-Yates.

      const mezclados = [...equipos];

      for (let i = mezclados.length - 1; i > 0; i--) {

        const j = crypto.randomInt(i + 1);

        [mezclados[i], mezclados[j]] =
          [mezclados[j], mezclados[i]];

      }

      // 7. Guardar las ocho asignaciones
      // dentro de la misma transacción.

      const asignaciones = [];

      for (let i = 0; i < 8; i++) {

        const participante = participantes[i];
        const equipo = mezclados[i];

        
const asignacionGuardada = await client.query(`
  UPDATE liguilla_participantes
  SET equipo_id = $1
  WHERE id = $2
    AND grupo_id = 1
    AND estado_pago = 'aprobado'
    AND equipo_id IS NULL
  RETURNING id, equipo_id
`, [
  equipo.id,
  participante.id
]);

// 🔒 Confirmar que realmente se guardó
// la asignación correspondiente.
if (asignacionGuardada.rowCount !== 1) {
  throw new Error(
    `No se pudo guardar la asignación del participante ${participante.id}.`
  );
}


        asignaciones.push({
          participante_id: participante.id,
          folio: participante.folio,
          nombre: participante.nombre,
          equipo_id: equipo.id,
          equipo: equipo.nombre,
          logo_url: equipo.logo_url
        });

      }

      // 8. Registrar el sorteo oficial.

      const sorteo = await client.query(`
        INSERT INTO liguilla_sorteos (
          grupo_id,
          algoritmo,
          total_participantes,
          total_equipos
        )
        VALUES (1, 'crypto-shuffle-v1', 8, 8)
        RETURNING id, realizado_en
      `);

      // 9. Marcar el grupo como sorteado.

      await client.query(`
        UPDATE liguilla_grupos
        SET estado = 'sorteado'
        WHERE id = 1
      `);

      // 10. Confirmar todos los cambios juntos.

      await client.query("COMMIT");

      res.set("Cache-Control", "no-store");

      return res.json({
        ok: true,
        mensaje: "Sorteo realizado correctamente.",
        sorteo_id: sorteo.rows[0].id,
        realizado_en: sorteo.rows[0].realizado_en,
        asignaciones
      });

    } catch (error) {

      if (client) {
        try {
          await client.query("ROLLBACK");
        } catch (e) {
          console.error(
            "Error revirtiendo sorteo:",
            e
          );
        }
      }

      console.error(
        "Error realizando sorteo Liguilla:",
        error
      );

      return res.status(500).json({
        ok: false,
        error: "No se pudo realizar el sorteo."
      });

    } finally {
      if (client) client.release();
    }

  }
);


/* ==========================================
   ⚽ EDITAR Y ELIMINAR EQUIPOS DE LIGUILLA
========================================== */

async function modificarEquipoLiguilla(req, res, eliminar = false) {

  const origen = req.get("Origin");

  if (origen) {
    try {
      if (new URL(origen).origin !==
          `${req.protocol}://${req.get("host")}`) {
        return res.status(403).json({
          ok: false,
          error: "Origen no autorizado."
        });
      }
    } catch {
      return res.status(403).json({
        ok: false,
        error: "Origen inválido."
      });
    }
  }

  const id = Number(req.params.id);

  if (!Number.isSafeInteger(id) || id <= 0) {
    return res.status(400).json({
      ok: false,
      error: "ID de equipo inválido."
    });
  }

  let nombre;
  let logoUrl;

  if (!eliminar) {

    nombre = typeof req.body?.nombre === "string"
      ? req.body.nombre.trim().replace(/\s+/g, " ")
      : "";

    logoUrl = typeof req.body?.logo_url === "string"
      ? req.body.logo_url.trim()
      : "";

    if (nombre.length < 2 || nombre.length > 80) {
      return res.status(400).json({
        ok: false,
        error: "El nombre debe tener entre 2 y 80 caracteres."
      });
    }

    if (logoUrl.length > 500) {
      return res.status(400).json({
        ok: false,
        error: "La URL del escudo es demasiado larga."
      });
    }

    if (logoUrl) {
      try {
        const url = new URL(logoUrl);

        if (
          url.protocol !== "https:" ||
          url.username ||
          url.password
        ) {
          throw new Error("URL inválida");
        }
      } catch {
        return res.status(400).json({
          ok: false,
          error: "El escudo debe tener una URL HTTPS válida."
        });
      }
    }
  }

  let client;

  try {
    client = await pool.connect();
    await client.query("BEGIN");

    const grupo = await client.query(`
      SELECT estado
      FROM liguilla_grupos
      WHERE id = 1
      FOR UPDATE
    `);

    if (!grupo.rows.length) {
      await client.query("ROLLBACK");

      return res.status(404).json({
        ok: false,
        error: "Grupo no encontrado."
      });
    }

    if (
      ["sorteado", "finalizado"].includes(grupo.rows[0].estado)
    ) {
      await client.query("ROLLBACK");

      return res.status(409).json({
        ok: false,
        error: "No puedes modificar equipos después del sorteo."
      });
    }

    const existente = await client.query(`
      SELECT id
      FROM liguilla_equipos
      WHERE id = $1 AND grupo_id = 1
      FOR UPDATE
    `, [id]);

    if (!existente.rows.length) {
      await client.query("ROLLBACK");

      return res.status(404).json({
        ok: false,
        error: "Equipo no encontrado."
      });
    }

    let resultado;

    if (eliminar) {

      resultado = await client.query(`
        DELETE FROM liguilla_equipos
        WHERE id = $1 AND grupo_id = 1
        RETURNING id, nombre
      `, [id]);

    } else {

      resultado = await client.query(`
        UPDATE liguilla_equipos
        SET nombre = $1,
            logo_url = $2
        WHERE id = $3 AND grupo_id = 1
        RETURNING id, nombre, logo_url
      `, [nombre, logoUrl || null, id]);

    }

    await client.query("COMMIT");

    return res.json({
      ok: true,
      mensaje: eliminar
        ? "Equipo eliminado correctamente."
        : "Equipo actualizado correctamente.",
      equipo: resultado.rows[0]
    });

  } catch (error) {

    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (e) {
        console.error("Error al revertir equipo:", e);
      }
    }

    if (error.code === "23505") {
      return res.status(409).json({
        ok: false,
        error: "Ya existe un equipo con ese nombre."
      });
    }

    console.error("Error modificando equipo:", error);

    return res.status(500).json({
      ok: false,
      error: "No se pudo modificar el equipo."
    });

  } finally {
    if (client) client.release();
  }
}

app.patch(
  "/admin/liguilla/equipos/:id",
  verificarAdmin,
  (req, res) => modificarEquipoLiguilla(req, res, false)
);

app.delete(
  "/admin/liguilla/equipos/:id",
  verificarAdmin,
  (req, res) => modificarEquipoLiguilla(req, res, true)
);


/* ==========================================
   ⚽ LIGUILLA EL INGE
   REGISTRO MANUAL DE EQUIPOS
========================================== */

// Consultar los equipos registrados.
app.get('/admin/liguilla/equipos',
  verificarAdmin,
  async (req, res) => {

    try {
      const resultado = await pool.query(`
        SELECT id, nombre, logo_url
        FROM liguilla_equipos
        WHERE grupo_id = 1
        ORDER BY id ASC
      `);

      res.set('Cache-Control', 'no-store');

      return res.json({
        ok: true,
        equipos: resultado.rows
      });

    } catch (error) {
      console.error('Error consultando equipos:', error);

      return res.status(500).json({
        ok: false,
        error: 'No se pudieron consultar los equipos.'
      });
    }
  }
);

// Registrar un equipo.
app.post('/admin/liguilla/equipos',
  verificarAdmin,
  async (req, res) => {

    const origen = req.get('Origin');

    if (origen) {
      try {
        if (
          new URL(origen).origin !==
          `${req.protocol}://${req.get('host')}`
        ) {
          return res.status(403).json({
            ok: false,
            error: 'Origen no autorizado.'
          });
        }
      } catch {
        return res.status(403).json({
          ok: false,
          error: 'Origen inválido.'
        });
      }
    }

    const nombre = typeof req.body?.nombre === 'string'
      ? req.body.nombre.trim().replace(/\s+/g, ' ')
      : '';

    const logoUrl = typeof req.body?.logo_url === 'string'
      ? req.body.logo_url.trim()
      : '';

    if (nombre.length < 2 || nombre.length > 80) {
      return res.status(400).json({
        ok: false,
        error: 'El nombre debe tener entre 2 y 80 caracteres.'
      });
    }

    if (logoUrl.length > 500) {
      return res.status(400).json({
        ok: false,
        error: 'La URL del escudo es demasiado larga.'
      });
    }

    if (logoUrl) {
      try {
        const url = new URL(logoUrl);

        if (
          url.protocol !== 'https:' ||
          url.username ||
          url.password
        ) {
          throw new Error('URL no permitida');
        }
      } catch {
        return res.status(400).json({
          ok: false,
          error: 'El escudo debe tener una URL HTTPS válida.'
        });
      }
    }

    let client;

    try {
      client = await pool.connect();
      await client.query('BEGIN');

      const grupoResultado = await client.query(`
        SELECT estado
        FROM liguilla_grupos
        WHERE id = 1
        FOR UPDATE
      `);

      if (!grupoResultado.rows.length) {
        await client.query('ROLLBACK');

        return res.status(404).json({
          ok: false,
          error: 'Grupo no encontrado.'
        });
      }

      if (
        ['sorteado', 'finalizado'].includes(
          grupoResultado.rows[0].estado
        )
      ) {
        await client.query('ROLLBACK');

        return res.status(409).json({
          ok: false,
          error: 'No puedes agregar equipos después del sorteo.'
        });
      }

      const conteo = await client.query(`
        SELECT COUNT(*)::INTEGER AS total
        FROM liguilla_equipos
        WHERE grupo_id = 1
      `);

      if (conteo.rows[0].total >= 8) {
        await client.query('ROLLBACK');

        return res.status(409).json({
          ok: false,
          error: 'Ya están registrados los ocho equipos.'
        });
      }

      const resultado = await client.query(`
        INSERT INTO liguilla_equipos (
          grupo_id, nombre, logo_url
        )
        VALUES (1, $1, $2)
        RETURNING id, nombre, logo_url
      `, [nombre, logoUrl || null]);

      await client.query('COMMIT');

      return res.status(201).json({
        ok: true,
        mensaje: 'Equipo registrado correctamente.',
        equipo: resultado.rows[0]
      });

    } catch (error) {

      if (client) {
        try {
          await client.query('ROLLBACK');
        } catch (e) {
          console.error('Error al revertir:', e);
        }
      }

      if (error.code === '23505') {
        return res.status(409).json({
          ok: false,
          error: 'Este equipo ya está registrado.'
        });
      }

      console.error('Error registrando equipo:', error);

      return res.status(500).json({
        ok: false,
        error: 'No se pudo registrar el equipo.'
      });

    } finally {
      if (client) client.release();
    }
  }
);



/* ==========================================
   🏆 LIGUILLA EL INGE
   ABRIR Y CERRAR INSCRIPCIONES
========================================== */

app.patch(
  '/admin/liguilla/grupo/1/estado',
  verificarAdmin,
  async (req, res) => {

    const origen = req.get('Origin');

    if (origen) {
      try {
        if (
          new URL(origen).origin !==
          `${req.protocol}://${req.get('host')}`
        ) {
          return res.status(403).json({
            ok: false,
            error: 'Origen no autorizado.'
          });
        }
      } catch {
        return res.status(403).json({
          ok: false,
          error: 'Origen inválido.'
        });
      }
    }

    const nuevoEstado = req.body?.estado;

    if (!['abierto', 'cerrado'].includes(nuevoEstado)) {
      return res.status(400).json({
        ok: false,
        error: 'Estado no válido.'
      });
    }

    let client;

    try {
      client = await pool.connect();
      await client.query('BEGIN');

      const resultado = await client.query(`
        SELECT id, cupos, estado
        FROM liguilla_grupos
        WHERE id = 1
        FOR UPDATE
      `);

      if (!resultado.rows.length) {
        await client.query('ROLLBACK');

        return res.status(404).json({
          ok: false,
          error: 'Grupo no encontrado.'
        });
      }

      const grupo = resultado.rows[0];

      if (['sorteado', 'finalizado'].includes(grupo.estado)) {
        await client.query('ROLLBACK');

        return res.status(409).json({
          ok: false,
          error: 'No puedes reabrir un grupo sorteado o finalizado.'
        });
      }

      if (nuevoEstado === 'abierto') {

        const conteo = await client.query(`
          SELECT COUNT(*)::INTEGER AS ocupados
          FROM liguilla_participantes
          WHERE grupo_id = 1
            AND estado_pago IN ('pendiente', 'aprobado')
        `);

        if (conteo.rows[0].ocupados >= grupo.cupos) {
          await client.query('ROLLBACK');

          return res.status(409).json({
            ok: false,
            error: 'El grupo ya tiene sus ocho lugares ocupados.'
          });
        }
      }

      await client.query(`
        UPDATE liguilla_grupos
        SET estado = $1
        WHERE id = 1
      `, [nuevoEstado]);

      await client.query('COMMIT');

      res.set('Cache-Control', 'no-store');

      return res.json({
        ok: true,
        estado: nuevoEstado,
        mensaje: nuevoEstado === 'abierto'
          ? 'Inscripciones abiertas correctamente.'
          : 'Inscripciones cerradas correctamente.'
      });

    } catch (error) {

      if (client) {
        try {
          await client.query('ROLLBACK');
        } catch (e) {
          console.error('Error al revertir:', e);
        }
      }

      console.error('Error cambiando estado Liguilla:', error);

      return res.status(500).json({
        ok: false,
        error: 'No se pudo cambiar el estado del grupo.'
      });

    } finally {
      if (client) client.release();
    }
  }
);


/* ==========================================
   🏆 LIGUILLA EL INGE
   APROBAR Y RECHAZAR PAGOS
========================================== */

app.patch(
  '/admin/liguilla/participantes/:id/pago',
  verificarAdmin,
  async (req, res) => {

    // Protección básica contra solicitudes de otro sitio.
    const origen = req.get('Origin');

    if (origen) {
      try {
        if (new URL(origen).origin !==
            `${req.protocol}://${req.get('host')}`) {
          return res.status(403).json({
            ok: false,
            error: 'Origen de solicitud no autorizado.'
          });
        }
      } catch {
        return res.status(403).json({
          ok: false,
          error: 'Origen inválido.'
        });
      }
    }

    const id = Number(req.params.id);
    const nuevoEstado = req.body?.estado_pago;

    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({
        ok: false,
        error: 'Participante inválido.'
      });
    }

    if (!['aprobado', 'rechazado'].includes(nuevoEstado)) {
      return res.status(400).json({
        ok: false,
        error: 'Estado de pago inválido.'
      });
    }

    let client;

    try {
      client = await pool.connect();
      await client.query('BEGIN');

      // Bloqueo del grupo para evitar cambios simultáneos.
      const grupoResultado = await client.query(`
        SELECT id, cupos, estado
        FROM liguilla_grupos
        WHERE id = 1
        FOR UPDATE
      `);

      if (!grupoResultado.rows.length) {
        await client.query('ROLLBACK');

        return res.status(404).json({
          ok: false,
          error: 'Grupo no encontrado.'
        });
      }

      const grupo = grupoResultado.rows[0];

      if (!['preparacion', 'abierto', 'cerrado']
        .includes(grupo.estado)) {

        await client.query('ROLLBACK');

        return res.status(409).json({
          ok: false,
          error: 'El grupo ya no permite modificar pagos.'
        });
      }

      const resultado = await client.query(`
        SELECT id, nombre, estado_pago
        FROM liguilla_participantes
        WHERE id = $1 AND grupo_id = 1
        FOR UPDATE
      `, [id]);

      if (!resultado.rows.length) {
        await client.query('ROLLBACK');

        return res.status(404).json({
          ok: false,
          error: 'Participante no encontrado.'
        });
      }

      const participante = resultado.rows[0];

      // Solo se pueden resolver pagos pendientes.
      if (participante.estado_pago !== 'pendiente') {
        await client.query('ROLLBACK');

        return res.status(409).json({
          ok: false,
          error: 'Este pago ya fue revisado.'
        });
      }

      if (nuevoEstado === 'aprobado') {

        const comprobante = await client.query(`
          SELECT id
          FROM liguilla_comprobantes
          WHERE participante_id = $1
        `, [id]);

        if (!comprobante.rows.length) {
          await client.query('ROLLBACK');

          return res.status(409).json({
            ok: false,
            error: 'El participante no tiene comprobante.'
          });
        }

        const conteo = await client.query(`
          SELECT COUNT(*)::INTEGER AS total
          FROM liguilla_participantes
          WHERE grupo_id = 1
            AND estado_pago = 'aprobado'
        `);

        if (conteo.rows[0].total >= grupo.cupos) {
          await client.query('ROLLBACK');

          return res.status(409).json({
            ok: false,
            error: 'Los ocho lugares ya están confirmados.'
          });
        }
      }

      await client.query(`
        UPDATE liguilla_participantes
        SET estado_pago = $1,
            aprobado_en = CASE
              WHEN $1 = 'aprobado' THEN NOW()
              ELSE NULL
            END
        WHERE id = $2
      `, [nuevoEstado, id]);

      // Guardar historial del cambio.
      await client.query(`
        INSERT INTO liguilla_pagos_auditoria (
          participante_id,
          estado_anterior,
          estado_nuevo
        )
        VALUES ($1, $2, $3)
      `, [
        id,
        participante.estado_pago,
        nuevoEstado
      ]);

      await client.query('COMMIT');

      res.set('Cache-Control', 'no-store');

      return res.json({
        ok: true,
        mensaje: nuevoEstado === 'aprobado'
          ? 'Pago aprobado correctamente.'
          : 'Pago rechazado correctamente.',
        participante_id: id,
        estado_pago: nuevoEstado
      });

    } catch (error) {

      if (client) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          console.error(
            'Error al revertir pago:',
            rollbackError
          );
        }
      }

      console.error(
        'Error al actualizar pago de Liguilla:',
        error
      );

      return res.status(500).json({
        ok: false,
        error: 'No se pudo actualizar el pago.'
      });

    } finally {
      if (client) client.release();
    }
  }
);


/* ==========================================
   🎁 ADMINISTRADOR DE PROMOCIONES
   QUINIELAS EL INGE
========================================== */

// Consultar todas las promociones
app.get('/admin/promociones', async (req, res) => {
  try {
    const resultado = await pool.query(`
      SELECT *
      FROM promociones
      ORDER BY inicio DESC, id DESC
    `);

    res.json(resultado.rows);
  } catch (error) {
    console.error('Error al consultar promociones:', error);
    res.status(500).json({
      error: 'No se pudieron consultar las promociones'
    });
  }
});

// Crear promoción
app.post('/admin/promociones', async (req, res) => {
  try {
    const {
      nombre,
      tipo,
      descuento,
      cantidad_min,
      cantidad_paquete,
      precio_paquete,
      inicio,
      fin
    } = req.body;

    if (!nombre || !String(nombre).trim()) {
      return res.status(400).json({
        error: 'Escribe el nombre de la promoción'
      });
    }

    if (!['porcentaje', 'paquete'].includes(tipo)) {
      return res.status(400).json({
        error: 'Tipo de promoción no válido'
      });
    }

    const inicioFecha = new Date(inicio);
    const finFecha = new Date(fin);

    if (
      !inicio || !fin ||
      Number.isNaN(inicioFecha.getTime()) ||
      Number.isNaN(finFecha.getTime()) ||
      finFecha <= inicioFecha
    ) {
      return res.status(400).json({
        error: 'Las fechas de la promoción no son válidas'
      });
    }

    let descuentoFinal = 0;
    let cantidadMinima = 1;
    let cantidadPaquete = null;
    let precioPaquete = null;

    if (tipo === 'porcentaje') {
      descuentoFinal = Number(descuento);
      cantidadMinima = Number(cantidad_min);

      if (
        !Number.isFinite(descuentoFinal) ||
        descuentoFinal <= 0 ||
        descuentoFinal > 100 ||
        !Number.isInteger(cantidadMinima) ||
        cantidadMinima < 1
      ) {
        return res.status(400).json({
          error: 'Porcentaje o cantidad mínima no válidos'
        });
      }
    }

    if (tipo === 'paquete') {
      cantidadPaquete = Number(cantidad_paquete);
      precioPaquete = Number(precio_paquete);

      if (
        !Number.isInteger(cantidadPaquete) ||
        cantidadPaquete < 1 ||
        !Number.isFinite(precioPaquete) ||
        precioPaquete < 0
      ) {
        return res.status(400).json({
          error: 'Cantidad o precio del paquete no válidos'
        });
      }
    }

    const resultado = await pool.query(`
      INSERT INTO promociones (
        nombre, tipo, descuento, cantidad_min,
        cantidad_paquete, precio_paquete,
        inicio, fin, habilitada
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE)
      RETURNING *
    `, [
      String(nombre).trim(),
      tipo,
      descuentoFinal,
      cantidadMinima,
      cantidadPaquete,
      precioPaquete,
      inicioFecha.toISOString(),
      finFecha.toISOString()
    ]);

    res.status(201).json({
      mensaje: 'Promoción creada correctamente',
      promocion: resultado.rows[0]
    });

  } catch (error) {
    console.error('Error al crear promoción:', error);
    res.status(500).json({
      error: 'No se pudo crear la promoción'
    });
  }
});

// Activar o desactivar promoción
app.patch('/admin/promociones/:id/estado', async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({
        error: 'Identificador no válido'
      });
    }

    if (typeof req.body.habilitada !== 'boolean') {
      return res.status(400).json({
        error: 'El estado debe ser verdadero o falso'
      });
    }

    const resultado = await pool.query(`
      UPDATE promociones
      SET habilitada = $1
      WHERE id = $2
      RETURNING *
    `, [req.body.habilitada, id]);

    if (!resultado.rows.length) {
      return res.status(404).json({
        error: 'Promoción no encontrada'
      });
    }

    res.json({
      mensaje: 'Estado actualizado correctamente',
      promocion: resultado.rows[0]
    });

  } catch (error) {
    console.error('Error al cambiar promoción:', error);
    res.status(500).json({
      error: 'No se pudo actualizar el estado'
    });
  }
});

// 🗑️ ELIMINAR PROMOCIÓN DEFINITIVAMENTE
app.delete('/admin/promociones/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({
        error: 'Identificador no válido'
      });
    }

    const resultado = await pool.query(`
      DELETE FROM promociones
      WHERE id = $1
      RETURNING id
    `, [id]);

    if (!resultado.rows.length) {
      return res.status(404).json({
        error: 'Promoción no encontrada'
      });
    }

    res.json({
      mensaje: 'Promoción eliminada correctamente'
    });

  } catch (error) {
    console.error('Error al eliminar promoción:', error);

    res.status(500).json({
      error: 'No se pudo eliminar la promoción'
    });
  }
});

/* ==========================================
   🎁 CÁLCULO AUTOMÁTICO DE PROMOCIONES
   QUINIELAS EL INGE
========================================== */

const PRECIO_BASE_QUINIELA = 50;


// ==========================================
// 🎟️ GENERAR FOLIO ÚNICO DE PARTICIPACIÓN
// ==========================================

async function obtenerOCrearFolio(jornada, envioId, db = pool) {

    const jornadaNumero = Number(jornada);

    if (
        !Number.isSafeInteger(jornadaNumero) ||
        jornadaNumero <= 0 ||
        typeof envioId !== "string" ||
        !envioId.trim()
    ) {
        throw new Error("Datos inválidos para generar el folio.");
    }

    for (let intento = 0; intento < 10; intento++) {

        const codigo = crypto
            .randomBytes(10)
            .toString("hex")
            .toUpperCase();

        const folio = `ING-${jornadaNumero}-${codigo}`;

        const resultado = await db.query(`
            INSERT INTO quinielas_folios (
                jornada,
                envio_id,
                folio
            )
            VALUES ($1, $2, $3)
            ON CONFLICT DO NOTHING
            RETURNING folio
        `, [
            jornadaNumero,
            envioId,
            folio
        ]);

        if (resultado.rows.length > 0) {
            return resultado.rows[0].folio;
        }

        const existente = await db.query(`
            SELECT folio
            FROM quinielas_folios
            WHERE jornada = $1
              AND envio_id = $2
        `, [
            jornadaNumero,
            envioId
        ]);

        if (existente.rows.length > 0) {
            return existente.rows[0].folio;
        }
    }

    throw new Error("No fue posible generar un folio único.");
}

// ==========================================
// 💰 PANEL FINANCIERO - SEMANAS DISPONIBLES
// ==========================================

app.get(
    "/admin/finanzas/semanas",
    verificarAdmin,
    async (req, res) => {

        res.set("Cache-Control", "no-store");

        try {

            const resultado = await pool.query(`
                SELECT DISTINCT jornada
                FROM (
                    SELECT jornada FROM partidos

                    UNION

                    SELECT jornada FROM predicciones
                ) AS semanas
                WHERE jornada IS NOT NULL
                  AND jornada > 0
                ORDER BY jornada DESC
            `);

            const semanas = resultado.rows.map(
                fila => Number(fila.jornada)
            );

            return res.json({
                ok: true,
                semana_actual: semanas[0] ?? null,
                semanas
            });

        } catch (error) {

            console.error(
                "❌ Error consultando semanas financieras:",
                error.message
            );

            return res.status(500).json({
                ok: false,
                error: "No se pudieron consultar las semanas."
            });

        }
    }
);

// ==========================================
// 💰 PANEL FINANCIERO - INTERFAZ ADMIN
// ==========================================

app.get(
    "/admin/finanzas",
    verificarAdmin,
    (req, res) => {

        res.set("Cache-Control", "no-store");

        res.sendFile(
            path.join(
                __dirname,
                "private",
                "finanzas-admin.html"
            )
        );

    }
);

// ==========================================
// 💰 CONSULTAR RESUMEN FINANCIERO
// EXCLUSIVO PARA ADMINISTRADOR
// ==========================================

app.get(
    "/admin/finanzas/resumen",
    verificarAdmin,
    async (req, res) => {

        res.set("Cache-Control", "no-store");

        try {

            const periodo = req.query.periodo ?? "semanal";

            let jornada = null;
            let desde = null;
            let hasta = null;

            const periodosPermitidos = [
                "semanal",
                "mensual",
                "anual",
                "historico"
            ];

            if (!periodosPermitidos.includes(periodo)) {
                return res.status(400).json({
                    ok: false,
                    error: "Periodo financiero no válido."
                });
            }

            // ==========================================
            // 📅 CONSULTA SEMANAL
            // ==========================================

            if (periodo === "semanal") {

                jornada = Number(req.query.jornada);

                if (
                    !Number.isSafeInteger(jornada) ||
                    jornada <= 0 ||
                    jornada > 2147483647
                ) {
                    return res.status(400).json({
                        ok: false,
                        error: "Selecciona una semana válida."
                    });
                }
            }

            // ==========================================
            // 📆 CONSULTA MENSUAL Y ANUAL
            // ==========================================

            if (
                periodo === "mensual" ||
                periodo === "anual"
            ) {

                const anio = Number(req.query.anio);

                if (
                    !Number.isInteger(anio) ||
                    anio < 2000 ||
                    anio > 2100
                ) {
                    return res.status(400).json({
                        ok: false,
                        error: "Selecciona un año válido."
                    });
                }

                if (periodo === "mensual") {

                    const mes = Number(req.query.mes);

                    if (
                        !Number.isInteger(mes) ||
                        mes < 1 ||
                        mes > 12
                    ) {
                        return res.status(400).json({
                            ok: false,
                            error: "Selecciona un mes válido."
                        });
                    }

                    const inicio = moment.tz(
                        {
                            year: anio,
                            month: mes - 1,
                            date: 1
                        },
                        "America/Mexico_City"
                    );

                    desde = inicio.format("YYYY-MM-DD");

                    hasta = inicio.clone()
                        .add(1, "month")
                        .format("YYYY-MM-DD");

                } else {

                    desde = `${anio}-01-01`;
                    hasta = `${anio + 1}-01-01`;

                }
            }

            // ==========================================
            // 💰 EJECUTAR CÁLCULOS FINANCIEROS
            // ==========================================

            const resumen =
                await obtenerResumenFinanciero(
                    jornada,
                    desde,
                    hasta
                );

            return res.json({
                ok: true,
                periodo,
                resumen,
                generado_en: moment()
                    .tz("America/Mexico_City")
                    .format("YYYY-MM-DD HH:mm:ss")
            });

        } catch (error) {

            console.error(
                "❌ Error consultando resumen financiero:",
                error
            );

            return res.status(500).json({
                ok: false,
                error: "No se pudo consultar el resumen financiero."
            });

        }
    }
);

// ==========================================
// 🏆 PANEL FINANCIERO - CONSULTAR PREMIOS
// EXCLUSIVO PARA ADMINISTRADOR
// ==========================================

app.get(
    "/admin/finanzas/premios",
    verificarAdmin,
    async (req, res) => {

        res.set("Cache-Control", "no-store");

        try {

            const jornada = Number(req.query.jornada);

            if (
                !Number.isSafeInteger(jornada) ||
                jornada <= 0 ||
                jornada > 2147483647
            ) {
                return res.status(400).json({
                    ok: false,
                    error: "Selecciona una semana válida."
                });
            }

            // Obtener premios registrados

            const resultado = await pool.query(`
                SELECT
                    id,
                    jornada,
                    lugar,
                    beneficiario,
                    folio,
                    monto,
                    estado,
                    metodo_pago,
                    referencia_pago,
                    observaciones,
                    fecha_registro,
                    fecha_entrega
                FROM finanzas_premios
                WHERE jornada = $1
                ORDER BY lugar ASC, id ASC
            `, [jornada]);

            const premios = resultado.rows.map(premio => ({
                ...premio,
                monto: Number(premio.monto)
            }));

            // Calcular importes por estado

            const totales = await pool.query(`
                SELECT

                    COALESCE(SUM(monto) FILTER (
                        WHERE estado <> 'Cancelado'
                    ), 0) AS premios_autorizados,

                    COALESCE(SUM(monto) FILTER (
                        WHERE estado = 'Entregado'
                    ), 0) AS premios_entregados,

                    COALESCE(SUM(monto) FILTER (
                        WHERE estado = 'Pendiente'
                    ), 0) AS premios_pendientes,

                    COALESCE(SUM(monto) FILTER (
                        WHERE estado = 'Cancelado'
                    ), 0) AS premios_cancelados

                FROM finanzas_premios
                WHERE jornada = $1
            `, [jornada]);

            const resumenPremios = Object.fromEntries(
                Object.entries(totales.rows[0]).map(
                    ([clave, valor]) => [
                        clave,
                        Number(valor) || 0
                    ]
                )
            );

            // Obtener información financiera de la semana

            const finanzas =
                await obtenerResumenFinanciero(jornada);

            const saldoDisponible = Math.round((
                finanzas.fondo_premios_recaudado -
                resumenPremios.premios_autorizados
            ) * 100) / 100;

            return res.json({
                ok: true,
                jornada,

                bolsa_prevista:
                    finanzas.bolsa_prevista,

                fondo_recaudado:
                    finanzas.fondo_premios_recaudado,

                ...resumenPremios,

                saldo_disponible: saldoDisponible,

                tiene_registros: premios.length > 0,

                premios
            });

        } catch (error) {

            console.error(
                "❌ Error consultando premios:",
                error.message
            );

            return res.status(500).json({
                ok: false,
                error: "No se pudieron consultar los premios."
            });

        }
    }
);

// ==========================================
// 📊 EVOLUCIÓN FINANCIERA MENSUAL
// ==========================================

app.get(
    "/admin/finanzas/evolucion",
    verificarAdmin,
    async (req, res) => {

        res.set("Cache-Control", "no-store");

        try {

            const anio = Number(req.query.anio);

            if (
                !Number.isInteger(anio) ||
                anio < 2000 ||
                anio > 2100
            ) {
                return res.status(400).json({
                    ok: false,
                    error: "Año no válido."
                });
            }

            const evolucion = [];

            for (let mes = 1; mes <= 12; mes++) {

                const inicio = moment.tz({
                    year: anio,
                    month: mes - 1,
                    date: 1
                }, "America/Mexico_City");

                const desde = inicio.format("YYYY-MM-DD");

                const hasta = inicio.clone()
                    .add(1, "month")
                    .format("YYYY-MM-DD");

                const resumen = await obtenerResumenFinanciero(
                    null,
                    desde,
                    hasta
                );

                evolucion.push({
                    mes,
                    ...resumen
                });
            }

            return res.json({
                ok: true,
                anio,
                evolucion
            });

        } catch (error) {

            console.error(
                "❌ Error en evolución financiera:",
                error
            );

            return res.status(500).json({
                ok: false,
                error: "No se pudo consultar la evolución financiera."
            });
        }
    }
);

// ==========================================
// 📗 EXPORTAR REPORTE FINANCIERO A EXCEL
// QUINIELAS EL INGE
// ==========================================

app.get(
    "/admin/finanzas/exportar-excel",
    verificarAdmin,
    async (req, res) => {

        res.set("Cache-Control", "no-store");

        try {

            const periodo = req.query.periodo || "mensual";

            const zona = "America/Mexico_City";
            const ahora = moment().tz(zona);

            const mesesExcel = [
                "Enero", "Febrero", "Marzo",
                "Abril", "Mayo", "Junio",
                "Julio", "Agosto", "Septiembre",
                "Octubre", "Noviembre", "Diciembre"
            ];

            const anio = Number(
                req.query.anio ?? ahora.year()
            );

            const mes = Number(
                req.query.mes ?? ahora.month() + 1
            );

            let jornada = null;
            let desde = null;
            let hasta = null;
            let titulo = "";
            let anterior = null;
            let tituloAnterior = "";

            if (
                !["semanal", "mensual", "anual", "historico"]
                    .includes(periodo) ||
                !Number.isInteger(anio) ||
                anio < 2000 ||
                anio > 2100
            ) {
                return res.status(400).json({
                    ok: false,
                    error: "Periodo no válido."
                });
            }

            // ==========================================
            // DETERMINAR PERIODO
            // ==========================================

            if (periodo === "semanal") {

                jornada = Number(req.query.jornada);

                if (
                    !Number.isSafeInteger(jornada) ||
                    jornada <= 0 ||
                    jornada > 2147483647
                ) {
                    return res.status(400).json({
                        ok: false,
                        error: "Semana no válida."
                    });
                }

                titulo = "Semana " + jornada;

                const consultaAnterior = await pool.query(`
                    SELECT MAX(jornada) AS jornada
                    FROM partidos
                    WHERE jornada < $1
                `, [jornada]);

                const semanaAnterior = Number(
                    consultaAnterior.rows[0].jornada
                );

                if (semanaAnterior > 0) {

                    anterior = await obtenerResumenFinanciero(
                        semanaAnterior
                    );

                    tituloAnterior =
                        "Semana " + semanaAnterior;
                }

            } else if (periodo === "mensual") {

                if (
                    !Number.isInteger(mes) ||
                    mes < 1 ||
                    mes > 12
                ) {
                    return res.status(400).json({
                        ok: false,
                        error: "Mes no válido."
                    });
                }

                const inicio = moment.tz({
                    year: anio,
                    month: mes - 1,
                    date: 1
                }, zona);

                desde = inicio.format("YYYY-MM-DD");

                hasta = inicio.clone()
                    .add(1, "month")
                    .format("YYYY-MM-DD");

                titulo = mesesExcel[mes - 1] + " " + anio;

                const inicioAnterior = inicio.clone()
                    .subtract(1, "month");

                anterior = await obtenerResumenFinanciero(
                    null,
                    inicioAnterior.format("YYYY-MM-DD"),
                    desde
                );

                tituloAnterior =
                    mesesExcel[inicioAnterior.month()] +
                    " " + inicioAnterior.year();

            } else if (periodo === "anual") {

                desde = `${anio}-01-01`;
                hasta = `${anio + 1}-01-01`;

                titulo = "Año " + anio;

                anterior = await obtenerResumenFinanciero(
                    null,
                    `${anio - 1}-01-01`,
                    desde
                );

                tituloAnterior = "Año " + (anio - 1);

            } else {

                titulo = "Histórico general";

            }

            const resumen = await obtenerResumenFinanciero(
                jornada,
                desde,
                hasta
            );

            // ==========================================
            // CREAR LIBRO EXCEL
            // ==========================================

            const libro = new ExcelJS.Workbook();

            libro.creator = "Quinielas El Inge";
            libro.created = new Date();

            const AZUL = "111C32";
            const DORADO = "E7BF65";
            const VERDE = "15803D";
            const ROJO = "DC2626";
            const BLANCO = "FFFFFF";
            const GRIS = "F1F5F9";

            const formatoMoneda = '"$"#,##0.00';
            const formatoNumero = '#,##0';
            const formatoPorcentaje = '+0.00%;-0.00%;0.00%';

            // ==========================================
            // DISEÑO GENERAL DE LAS HOJAS
            // ==========================================

            function crearHoja(nombre, encabezados, anchos) {

                const hoja = libro.addWorksheet(nombre, {
                    views: [{
                        state: "frozen",
                        ySplit: 5,
                        showGridLines: false
                    }]
                });

                const ultima = encabezados.length;

                hoja.mergeCells(1, 1, 1, ultima);
                hoja.mergeCells(2, 1, 2, ultima);
                hoja.mergeCells(3, 1, 3, ultima);

                hoja.getCell("A1").value =
                    "QUINIELAS EL INGE";

                hoja.getCell("A2").value =
                    nombre.toUpperCase() + " | " + titulo;

                hoja.getCell("A3").value =
                    "Generado: " +
                    ahora.format("DD/MM/YYYY HH:mm:ss");

                for (let fila = 1; fila <= 3; fila++) {

                    const celda = hoja.getCell(fila, 1);

                    celda.fill = {
                        type: "pattern",
                        pattern: "solid",
                        fgColor: { argb: "FF" + AZUL }
                    };

                    celda.font = {
                        name: "Calibri",
                        bold: true,
                        size: fila === 1 ? 20 : 12,
                        color: {
                            argb: "FF" +
                                (fila === 1 ? DORADO : BLANCO)
                        }
                    };

                    celda.alignment = {
                        horizontal: "center",
                        vertical: "middle"
                    };

                    hoja.getRow(fila).height =
                        fila === 1 ? 38 : 25;
                }

                hoja.getRow(5).values = encabezados;

                hoja.getRow(5).height = 30;

                hoja.getRow(5).eachCell(celda => {

                    celda.fill = {
                        type: "pattern",
                        pattern: "solid",
                        fgColor: { argb: "FF" + DORADO }
                    };

                    celda.font = {
                        bold: true,
                        color: { argb: "FF" + AZUL }
                    };

                    celda.alignment = {
                        horizontal: "center",
                        vertical: "middle",
                        wrapText: true
                    };
                });

                anchos.forEach((ancho, i) => {
                    hoja.getColumn(i + 1).width = ancho;
                });

                hoja.properties.tabColor = {
                    argb: "FF" + DORADO
                };

                hoja.pageSetup.orientation = "landscape";
                hoja.pageSetup.fitToPage = true;
                hoja.pageSetup.fitToWidth = 1;
                hoja.pageSetup.fitToHeight = 0;

                return hoja;
            }

            function agregarFila(hoja, valores) {

                const fila = hoja.addRow(valores);

                fila.height = 25;

                fila.eachCell(celda => {

                    celda.font = {
                        name: "Calibri",
                        size: 11,
                        color: { argb: "FF" + AZUL }
                    };

                    celda.fill = {
                        type: "pattern",
                        pattern: "solid",
                        fgColor: {
                            argb: "FF" +
                                (fila.number % 2 === 0
                                    ? GRIS
                                    : BLANCO)
                        }
                    };

                    celda.alignment = {
                        vertical: "middle",
                        wrapText: true
                    };

                });

                return fila;
            }

            function agregarIndicador(
                hoja,
                nombre,
                valor,
                detalle,
                monetario = true
            ) {

                const fila = agregarFila(
                    hoja,
                    [nombre, Number(valor) || 0, detalle]
                );

                fila.getCell(2).numFmt = monetario
                    ? formatoMoneda
                    : formatoNumero;

                fila.getCell(2).font = {
                    bold: true,
                    color: { argb: "FF" + AZUL }
                };

                fila.height = 32;

                return fila;
            }

            // ==========================================
            // HOJA 1: RESUMEN ECONÓMICO
            // ==========================================

            const economia = crearHoja(
                "Resumen económico",
                ["Indicador", "Importe", "Descripción"],
                [36, 22, 65]
            );

            const indicadoresEconomicos = [

                ["Importe original",
                    resumen.importe_original,
                    "Importe antes de descuentos"],

                ["Recaudación prevista",
                    resumen.recaudacion_prevista,
                    "Importe después de descuentos"],

                ["Ingresos recibidos",
                    resumen.ingresos_recibidos,
                    "Compras con pago confirmado"],

                ["Ingresos pendientes",
                    resumen.ingresos_pendientes,
                    "Importes pendientes de confirmar"],

                ["Comisión prevista",
                    resumen.comision_prevista,
                    "Comisión administrativa estimada"],

                ["Comisión generada",
                    resumen.comision_generada,
                    "Comisión de compras pagadas"],

                ["Comisión pendiente",
                    resumen.comision_pendiente,
                    "Comisión de compras pendientes"],

                ["Bolsa prevista",
                    resumen.bolsa_prevista,
                    "Fondo de premios estimado"],

                ["Fondo de premios recaudado",
                    resumen.fondo_premios_recaudado,
                    "Fondo procedente de compras pagadas"],

                ["Descuentos otorgados",
                    resumen.descuentos_otorgados,
                    "Ahorro aplicado en promociones"]

            ];

            indicadoresEconomicos.forEach(item => {
                agregarIndicador(economia, ...item);
            });

            agregarIndicador(
                economia,
                "Compras inconsistentes",
                resumen.compras_inconsistentes,
                "Excluidas del cálculo financiero",
                false
            );

            // ==========================================
            // HOJA 2: CONTROL DE COBRANZA
            // ==========================================

            const cobranza = crearHoja(
                "Control de cobranza",
                ["Indicador", "Resultado", "Descripción"],
                [36, 22, 65]
            );

            agregarIndicador(
                cobranza,
                "Ingresos recibidos",
                resumen.ingresos_recibidos,
                "Pagos confirmados"
            );

            agregarIndicador(
                cobranza,
                "Ingresos pendientes",
                resumen.ingresos_pendientes,
                "Pendientes de confirmar"
            );

            agregarIndicador(
                cobranza,
                "Quinielas pagadas",
                resumen.quinielas_pagadas,
                "Cantidad con pago confirmado",
                false
            );

            agregarIndicador(
                cobranza,
                "Quinielas pendientes",
                resumen.quinielas_pendientes,
                "Cantidad pendiente de confirmar",
                false
            );

            const porcentajeCobranza =
                resumen.recaudacion_prevista > 0
                    ? resumen.ingresos_recibidos /
                        resumen.recaudacion_prevista
                    : null;

            const filaCobranza = agregarFila(cobranza, [
                "Porcentaje de cobranza",
                porcentajeCobranza,
                "Ingresos recibidos respecto al total previsto"
            ]);

            filaCobranza.getCell(2).numFmt = "0.00%";

            // ==========================================
            // HOJA 3: VENTAS Y PROMOCIONES
            // ==========================================

            const ventas = crearHoja(
                "Ventas y promociones",
                ["Indicador", "Resultado", "Descripción"],
                [36, 22, 65]
            );

            const indicadoresVentas = [

                ["Total de compras",
                    resumen.total_compras,
                    "Operaciones registradas", false],

                ["Quinielas registradas",
                    resumen.total_quinielas,
                    "Total de participaciones", false],

                ["Compras normales",
                    resumen.compras_normales,
                    "Compras sin descuento", false],

                ["Compras promocionales",
                    resumen.compras_promocionales,
                    "Compras con descuento", false],

                ["Quinielas promocionales",
                    resumen.quinielas_promocionales,
                    "Participaciones con promoción", false],

                ["Descuentos otorgados",
                    resumen.descuentos_otorgados,
                    "Importe total descontado", true]

            ];

            indicadoresVentas.forEach(item => {
                agregarIndicador(ventas, ...item);
            });

            // ==========================================
            // HOJA 4: COMPARATIVAS
            // ==========================================

            const comparativas = crearHoja(
                "Comparativas",
                [
                    "Indicador",
                    titulo,
                    tituloAnterior || "Sin periodo anterior",
                    "Variación"
                ],
                [36, 25, 25, 20]
            );

            if (anterior) {

                const indicadores = [

                    ["Recaudación prevista",
                        "recaudacion_prevista", true],

                    ["Ingresos confirmados",
                        "ingresos_recibidos", true],

                    ["Comisión generada",
                        "comision_generada", true],

                    ["Quinielas registradas",
                        "total_quinielas", false]

                ];

                indicadores.forEach(([nombre, clave, dinero]) => {

                    const actual = Number(resumen[clave]) || 0;
                    const previo = Number(anterior[clave]) || 0;

                    const variacion = previo !== 0
                        ? (actual - previo) / previo
                        : actual === 0 ? 0 : null;

                    const fila = agregarFila(comparativas, [
                        nombre,
                        actual,
                        previo,
                        variacion === null
                            ? "Sin base porcentual"
                            : variacion
                    ]);

                    fila.getCell(2).numFmt =
                        dinero ? formatoMoneda : formatoNumero;

                    fila.getCell(3).numFmt =
                        dinero ? formatoMoneda : formatoNumero;

                    fila.getCell(4).numFmt = formatoPorcentaje;

                    fila.getCell(4).font = {
                        bold: true,
                        color: {
                            argb: "FF" + (
                                variacion > 0 ? VERDE :
                                variacion < 0 ? ROJO : AZUL
                            )
                        }
                    };

                });

            } else {

                agregarFila(comparativas, [
                    "Sin periodo anterior comparable"
                ]);

            }

            agregarFila(comparativas, [
                "Compras inconsistentes excluidas",
                resumen.compras_inconsistentes,
                anterior
                    ? anterior.compras_inconsistentes
                    : null
            ]);

            // ==========================================
            // HOJA 5: EVOLUCIÓN ANUAL
            // ==========================================

            const anioEvolucion =
                ["mensual", "anual"].includes(periodo)
                    ? anio
                    : ahora.year();

            const evolucion = crearHoja(
                "Evolución anual",
                [
                    "Mes",
                    "Recaudación prevista",
                    "Ingresos recibidos",
                    "Ingresos pendientes",
                    "Comisión generada",
                    "Fondo de premios",
                    "Descuentos",
                    "Quinielas",
                    "Pagadas",
                    "Pendientes",
                    "Compras excluidas"
                ],
                [18, 24, 23, 23, 23, 23, 20, 15, 15, 15, 20]
            );

            evolucion.getCell("A2").value =
                "EVOLUCIÓN FINANCIERA " + anioEvolucion;

            for (let m = 1; m <= 12; m++) {

                const inicio = moment.tz({
                    year: anioEvolucion,
                    month: m - 1,
                    date: 1
                }, zona);

                const datosMes = await obtenerResumenFinanciero(
                    null,
                    inicio.format("YYYY-MM-DD"),
                    inicio.clone()
                        .add(1, "month")
                        .format("YYYY-MM-DD")
                );

                const fila = agregarFila(evolucion, [

                    mesesExcel[m - 1],

                    datosMes.recaudacion_prevista,
                    datosMes.ingresos_recibidos,
                    datosMes.ingresos_pendientes,
                    datosMes.comision_generada,
                    datosMes.fondo_premios_recaudado,
                    datosMes.descuentos_otorgados,

                    datosMes.total_quinielas,
                    datosMes.quinielas_pagadas,
                    datosMes.quinielas_pendientes,
                    datosMes.compras_inconsistentes

                ]);

                for (let c = 2; c <= 7; c++) {
                    fila.getCell(c).numFmt = formatoMoneda;
                }

                for (let c = 8; c <= 11; c++) {
                    fila.getCell(c).numFmt = formatoNumero;
                }
            }

            const total = evolucion.addRow(["TOTAL ANUAL"]);

            for (let c = 2; c <= 11; c++) {

                const letra = evolucion.getColumn(c).letter;

                total.getCell(c).value = {
                    formula: `SUM(${letra}6:${letra}17)`
                };

                total.getCell(c).numFmt = c <= 7
                    ? formatoMoneda
                    : formatoNumero;
            }

            total.height = 30;

            total.eachCell(celda => {

                celda.fill = {
                    type: "pattern",
                    pattern: "solid",
                    fgColor: { argb: "FF" + AZUL }
                };

                celda.font = {
                    bold: true,
                    color: { argb: "FF" + DORADO }
                };
            });

            // ==========================================
            // NOTAS FINANCIERAS
            // ==========================================

            libro.eachSheet(hoja => {

                hoja.addRow([]);

                const nota = hoja.addRow([
                    "Importes en pesos mexicanos (MXN)."
                ]);

                hoja.mergeCells(
                    nota.number, 1,
                    nota.number, hoja.columnCount
                );

                const notaPago = hoja.addRow([
                    "Los ingresos corresponden al estado actual de pago de las compras registradas en cada periodo."
                ]);

                hoja.mergeCells(
                    notaPago.number, 1,
                    notaPago.number, hoja.columnCount
                );

                notaPago.height = 32;

                notaPago.getCell(1).alignment = {
                    wrapText: true
                };

                const notaPeriodo = hoja.addRow([
                    "Los periodos en curso pueden estar incompletos. No se incluyen premios entregados ni operaciones de Liguilla."
                ]);

                hoja.mergeCells(
                    notaPeriodo.number, 1,
                    notaPeriodo.number, hoja.columnCount
                );

                notaPeriodo.height = 32;

                notaPeriodo.getCell(1).alignment = {
                    wrapText: true
                };

            });

            // ==========================================
            // DESCARGAR ARCHIVO
            // ==========================================

            const nombreArchivo =
                "Finanzas_El_Inge_" +
                titulo.replace(/[^a-zA-Z0-9]+/g, "_") +
                "_" + ahora.format("YYYY-MM-DD") +
                ".xlsx";

            const archivo = await libro.xlsx.writeBuffer();

            res.setHeader(
                "Content-Type",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            );

            res.setHeader(
                "Content-Disposition",
                `attachment; filename="${nombreArchivo}"`
            );

            return res.send(Buffer.from(archivo));

        } catch (error) {

            console.error(
                "❌ Error exportando Excel financiero:",
                error
            );

            return res.status(500).json({
                ok: false,
                error: "No se pudo generar el reporte Excel."
            });

        }
    }
);

// ==========================================
// 📄 EXPORTAR REPORTE FINANCIERO A PDF
// ==========================================

app.get(
    "/admin/finanzas/exportar-pdf",
    verificarAdmin,
    async (req, res) => {

        res.set("Cache-Control", "no-store");

        try {

            const zona = "America/Mexico_City";
            const ahora = moment().tz(zona);

            const periodo = req.query.periodo || "mensual";

            const anio = Number(
                req.query.anio ?? ahora.year()
            );

            const mes = Number(
                req.query.mes ?? ahora.month() + 1
            );

            const mesesPDF = [
                "Enero", "Febrero", "Marzo",
                "Abril", "Mayo", "Junio",
                "Julio", "Agosto", "Septiembre",
                "Octubre", "Noviembre", "Diciembre"
            ];

            let jornada = null;
            let desde = null;
            let hasta = null;
            let titulo = "Histórico general";

            let anterior = null;
            let tituloAnterior = "";

            if (
                !["semanal", "mensual", "anual", "historico"]
                    .includes(periodo) ||
                !Number.isInteger(anio) ||
                anio < 2000 ||
                anio > 2100
            ) {
                return res.status(400).json({
                    ok: false,
                    error: "Periodo no válido."
                });
            }

            // DETERMINAR PERIODO

            if (periodo === "semanal") {

                jornada = Number(req.query.jornada);

                if (
                    !Number.isSafeInteger(jornada) ||
                    jornada <= 0 ||
                    jornada > 2147483647
                ) {
                    return res.status(400).json({
                        ok: false,
                        error: "Semana no válida."
                    });
                }

                titulo = "Semana " + jornada;

                const consulta = await pool.query(`
                    SELECT MAX(jornada) AS jornada
                    FROM partidos
                    WHERE jornada < $1
                `, [jornada]);

                const previa = Number(
                    consulta.rows[0].jornada
                );

                if (previa > 0) {

                    anterior =
                        await obtenerResumenFinanciero(previa);

                    tituloAnterior = "Semana " + previa;
                }

            } else if (periodo === "mensual") {

                if (
                    !Number.isInteger(mes) ||
                    mes < 1 ||
                    mes > 12
                ) {
                    return res.status(400).json({
                        ok: false,
                        error: "Mes no válido."
                    });
                }

                const inicio = moment.tz({
                    year: anio,
                    month: mes - 1,
                    date: 1
                }, zona);

                desde = inicio.format("YYYY-MM-DD");

                hasta = inicio.clone()
                    .add(1, "month")
                    .format("YYYY-MM-DD");

                titulo = mesesPDF[mes - 1] + " " + anio;

                const previo = inicio.clone()
                    .subtract(1, "month");

                if (previo.year() >= 2000) {

                    anterior = await obtenerResumenFinanciero(
                        null,
                        previo.format("YYYY-MM-DD"),
                        desde
                    );

                    tituloAnterior =
                        mesesPDF[previo.month()] +
                        " " + previo.year();
                }

            } else if (periodo === "anual") {

                desde = `${anio}-01-01`;
                hasta = `${anio + 1}-01-01`;

                titulo = "Año " + anio;

                if (anio > 2000) {

                    anterior = await obtenerResumenFinanciero(
                        null,
                        `${anio - 1}-01-01`,
                        desde
                    );

                    tituloAnterior = "Año " + (anio - 1);
                }
            }

            const r = await obtenerResumenFinanciero(
                jornada,
                desde,
                hasta
            );

            // ==========================================
            // DISEÑO DEL PDF
            // ==========================================

            const doc = new PDFDocument({
                size: "A4",
                layout: "portrait",
                margin: 35,
                info: {
                    Title: "Reporte financiero - " + titulo,
                    Author: "Quinielas El Inge"
                }
            });

            const partes = [];

            const archivoPDF = new Promise((resolve, reject) => {

                doc.on("data", parte => partes.push(parte));

                doc.on("end", () => {
                    resolve(Buffer.concat(partes));
                });

                doc.on("error", reject);
            });

            const AZUL = "#111C32";
            const DORADO = "#E7BF65";
            const VERDE = "#15803D";
            const ROJO = "#DC2626";
            const GRIS = "#64748B";
            const CLARO = "#F1F5F9";

            const ancho = doc.page.width;

            const monedaPDF = valor =>
                new Intl.NumberFormat("es-MX", {
                    style: "currency",
                    currency: "MXN"
                }).format(Number(valor) || 0);

            const numeroPDF = valor =>
                new Intl.NumberFormat("es-MX")
                    .format(Number(valor) || 0);

            // ENCABEZADO

            doc.rect(0, 0, ancho, 120)
                .fill(AZUL);

            doc.rect(0, 120, ancho, 4)
                .fill(DORADO);

            doc.font("Helvetica-Bold")
                .fontSize(22)
                .fillColor(DORADO)
                .text(
                    "QUINIELAS EL INGE",
                    35, 24,
                    { width: ancho - 150 }
                );

            doc.fontSize(13)
                .fillColor("#FFFFFF")
                .text("REPORTE FINANCIERO", 35, 53);

            doc.font("Helvetica")
                .fontSize(12)
                .text(titulo, 35, 75);

            doc.fontSize(9)
                .fillColor("#CBD5E1")
                .text(
                    "Generado: " +
                    ahora.format("DD/MM/YYYY HH:mm"),
                    35, 95
                );

            // LOGO OFICIAL

            try {

                doc.image(
                    path.join(
                        __dirname,
                        "public",
                        "quinielasinge.png"
                    ),
                    ancho - 115,
                    20,
                    {
                        fit: [80, 80],
                        align: "center",
                        valign: "center"
                    }
                );

            } catch (error) {

                console.warn(
                    "No se pudo cargar el logo financiero:",
                    error.message
                );
            }

            // ==========================================
            // TARJETAS PRINCIPALES
            // ==========================================

            function tarjeta(x, y, nombre, valor, color) {

                const w = (ancho - 82) / 2;

                doc.roundedRect(x, y, w, 65, 7)
                    .fill(CLARO);

                doc.rect(x, y + 7, 4, 51)
                    .fill(color);

                doc.font("Helvetica-Bold")
                    .fontSize(9)
                    .fillColor(GRIS)
                    .text(
                        nombre.toUpperCase(),
                        x + 14,
                        y + 13,
                        { width: w - 28 }
                    );

                doc.fontSize(20)
                    .fillColor(color)
                    .text(
                        valor,
                        x + 14,
                        y + 32,
                        { width: w - 28 }
                    );
            }

            const segundaColumna =
                35 + (ancho - 82) / 2 + 12;

            tarjeta(
                35, 145,
                "Recaudación prevista",
                monedaPDF(r.recaudacion_prevista),
                AZUL
            );

            tarjeta(
                segundaColumna, 145,
                "Ingresos confirmados",
                monedaPDF(r.ingresos_recibidos),
                VERDE
            );

            tarjeta(
                35, 222,
                "Ingresos pendientes",
                monedaPDF(r.ingresos_pendientes),
                "#B45309"
            );

            tarjeta(
                segundaColumna, 222,
                "Comisión generada",
                monedaPDF(r.comision_generada),
                VERDE
            );

            // ==========================================
            // TABLAS FINANCIERAS
            // ==========================================

            let y = 307;

            function encabezadoSeccion(texto) {

                doc.roundedRect(
                    35, y, ancho - 70, 25, 4
                ).fill(AZUL);

                doc.font("Helvetica-Bold")
                    .fontSize(10)
                    .fillColor(DORADO)
                    .text(texto, 45, y + 8);

                y += 30;
            }

            function fila(nombre, valor, indice) {

                if (indice % 2 === 0) {

                    doc.rect(
                        35, y, ancho - 70, 19
                    ).fill(CLARO);
                }

                doc.font("Helvetica")
                    .fontSize(10)
                    .fillColor(AZUL)
                    .text(nombre, 45, y + 5, {
                        width: ancho - 230
                    });

                doc.font("Helvetica-Bold")
                    .text(
                        valor,
                        ancho - 180,
                        y + 5,
                        {
                            width: 135,
                            align: "right"
                        }
                    );

                y += 19;
            }

            encabezadoSeccion("DESGLOSE ECONÓMICO");

            [
                ["Importe original", r.importe_original],
                ["Comisión prevista", r.comision_prevista],
                ["Comisión pendiente", r.comision_pendiente],
                ["Bolsa de premios prevista", r.bolsa_prevista],
                ["Fondo de premios recaudado", r.fondo_premios_recaudado],
                ["Descuentos otorgados", r.descuentos_otorgados]

            ].forEach(([nombre, valor], i) => {

                fila(nombre, monedaPDF(valor), i);
            });

            y += 10;

            encabezadoSeccion("VENTAS Y PROMOCIONES");

            [
                ["Total de compras", r.total_compras],
                ["Quinielas registradas", r.total_quinielas],
                ["Quinielas pagadas", r.quinielas_pagadas],
                ["Quinielas pendientes", r.quinielas_pendientes],
                ["Compras normales", r.compras_normales],
                ["Compras promocionales", r.compras_promocionales],
                ["Quinielas promocionales", r.quinielas_promocionales]

            ].forEach(([nombre, valor], i) => {

                fila(nombre, numeroPDF(valor), i);
            });

            y += 12;

            doc.font("Helvetica")
                .fontSize(9)
                .fillColor(GRIS)
                .text(
                    "Compras inconsistentes excluidas: " +
                    numeroPDF(r.compras_inconsistentes),
                    35, y,
                    { width: ancho - 70 }
                );

            doc.fontSize(9)
                .text(
                    "Importes en MXN. Estado actual de pago de las compras del periodo. No incluye premios entregados ni Liguilla.",
                    35, y + 18,
                    { width: ancho - 70 }
                );

            // ==========================================
            // PÁGINA 2: COMPARATIVAS Y COBRANZA
            // ==========================================

            doc.addPage();

            doc.rect(0, 0, ancho, 80)
                .fill(AZUL);

            doc.font("Helvetica-Bold")
                .fontSize(20)
                .fillColor(DORADO)
                .text("ANÁLISIS FINANCIERO", 35, 20);

            doc.font("Helvetica")
                .fontSize(12)
                .fillColor("#FFFFFF")
                .text(titulo, 35, 48);

            y = 100;

            encabezadoSeccion("ESTADO DE COBRANZA");

            const porcentaje =
                r.recaudacion_prevista > 0
                    ? r.ingresos_recibidos /
                        r.recaudacion_prevista
                    : 0;

            const anchoBarra = ancho - 70;

            doc.roundedRect(
                35, y, anchoBarra, 22, 5
            ).fill("#FDE68A");

            const proporcion = Math.max(
                0, Math.min(1, porcentaje)
            );

            if (proporcion > 0) {

                doc.rect(
                    35, y,
                    anchoBarra * proporcion,
                    22
                ).fill(VERDE);
            }

            doc.font("Helvetica-Bold")
                .fontSize(12)
                .fillColor(VERDE)
                .text(
                    r.recaudacion_prevista > 0
                        ? (porcentaje * 100).toFixed(2) +
                            "% de cobranza confirmada"
                        : "Sin importe previsto",
                    35, y + 35
                );

            y += 70;

            encabezadoSeccion("DISTRIBUCIÓN DE INGRESOS");

            fila(
                "Comisión generada",
                monedaPDF(r.comision_generada),
                0
            );

            fila(
                "Fondo de premios recaudado",
                monedaPDF(r.fondo_premios_recaudado),
                1
            );

            fila(
                "Total de ingresos confirmados",
                monedaPDF(r.ingresos_recibidos),
                2
            );

            y += 20;

            encabezadoSeccion("COMPARATIVA DE CRECIMIENTO");

            if (anterior) {

                doc.font("Helvetica")
                    .fontSize(10)
                    .fillColor(GRIS)
                    .text(
                        titulo + " vs. " + tituloAnterior,
                        35, y
                    );

                y += 25;

                const indicadores = [

                    ["Recaudación prevista",
                        "recaudacion_prevista", true],

                    ["Ingresos confirmados",
                        "ingresos_recibidos", true],

                    ["Comisión generada",
                        "comision_generada", true],

                    ["Quinielas registradas",
                        "total_quinielas", false]

                ];

                indicadores.forEach(
                    ([nombre, clave, dinero]) => {

                        const actual = Number(r[clave]) || 0;

                        const previo =
                            Number(anterior[clave]) || 0;

                        const cambio = previo > 0
                            ? (actual - previo) / previo * 100
                            : actual === 0 ? 0 : null;

                        const formato = dinero
                            ? monedaPDF
                            : numeroPDF;

                        doc.roundedRect(
                            35, y, ancho - 70, 65, 6
                        ).fill(CLARO);

                        doc.font("Helvetica-Bold")
                            .fontSize(11)
                            .fillColor(AZUL)
                            .text(nombre, 45, y + 10);

                        doc.fontSize(16)
                            .text(
                                formato(actual),
                                45, y + 28
                            );

                        doc.font("Helvetica")
                            .fontSize(9)
                            .fillColor(GRIS)
                            .text(
                                "Anterior: " + formato(previo),
                                45, y + 48
                            );

                        doc.font("Helvetica-Bold")
                            .fontSize(12)
                            .fillColor(
                                cambio > 0 ? VERDE :
                                cambio < 0 ? ROJO : GRIS
                            )
                            .text(
                                cambio === null
                                    ? "Sin base porcentual"
                                    : (cambio > 0 ? "+" : "") +
                                        cambio.toFixed(2) + "%",
                                ancho - 195,
                                y + 29,
                                {
                                    width: 145,
                                    align: "right"
                                }
                            );

                        y += 75;
                    }
                );

                doc.font("Helvetica")
                    .fontSize(9)
                    .fillColor(GRIS)
                    .text(
                        "Compras excluidas: periodo actual " +
                        r.compras_inconsistentes +
                        "; periodo anterior " +
                        anterior.compras_inconsistentes + ".",
                        35, y,
                        { width: ancho - 70 }
                    );

                y += 25;

            } else {

                doc.font("Helvetica")
                    .fontSize(11)
                    .fillColor(GRIS)
                    .text(
                        "No existe un periodo anterior comparable.",
                        35, y
                    );

                y += 30;
            }

            doc.font("Helvetica")
                .fontSize(9)
                .fillColor(GRIS)
                .text(
                    "Los periodos en curso pueden estar incompletos. Las variaciones no representan necesariamente ganancias o pérdidas definitivas.",
                    35, y,
                    { width: ancho - 70 }
                );

            // ==========================================
            // FINALIZAR Y DESCARGAR
            // ==========================================

            doc.end();

            const archivo = await archivoPDF;

            const nombreArchivo =
                "Finanzas_El_Inge_" +
                titulo.replace(/[^a-zA-Z0-9]+/g, "_") +
                "_" + ahora.format("YYYY-MM-DD") +
                ".pdf";

            res.setHeader(
                "Content-Type",
                "application/pdf"
            );

            res.setHeader(
                "Content-Disposition",
                `attachment; filename="${nombreArchivo}"`
            );

            return res.send(archivo);

        } catch (error) {

            console.error(
                "Error exportando PDF financiero:",
                error
            );

            return res.status(500).json({
                ok: false,
                error: "No se pudo generar el reporte PDF."
            });
        }
    }
);

// ==========================================
// 💰 MOTOR DE CÁLCULOS FINANCIEROS
// QUINIELAS EL INGE
// ==========================================

async function obtenerResumenFinanciero(
    jornada = null,
    desde = null,
    hasta = null
) {
    const resultado = await pool.query(`
        WITH quinielas AS (
          SELECT
            jornada,
            envio_id,
            MIN(fecha_envio) AS fecha_registro,
            BOOL_AND(
                    COALESCE(estado_pago = 'Pagado', FALSE)
                ) AS pagada
            FROM predicciones
            WHERE ($1::integer IS NULL OR jornada = $1)
              AND envio_id IS NOT NULL
              AND TRIM(envio_id) <> ''
            GROUP BY jornada, envio_id
        ),

        compras AS (
            SELECT
                c.compra_id,
                c.cantidad,
                c.precio_normal,
                c.precio_final,
                c.ahorro,

                COUNT(q.envio_id)::int AS registradas,

                COALESCE(
                    BOOL_AND(q.pagada),
                    FALSE
                )
                AND COUNT(q.envio_id) = c.cantidad
                AS pagada,

                ROUND(c.precio_final * 0.20, 2) AS comision

            FROM compras_quinielas c

            LEFT JOIN compras_quinielas_envios ce
                ON ce.compra_id = c.compra_id

            LEFT JOIN quinielas q
                ON q.envio_id = ce.envio_id
                AND q.jornada = c.jornada

            WHERE ($1::integer IS NULL OR c.jornada = $1)

AND (
    $2::date IS NULL
    OR (
        c.fecha_compra AT TIME ZONE 'America/Mexico_City'
    )::date >= $2::date
)

AND (
    $3::date IS NULL
    OR (
        c.fecha_compra AT TIME ZONE 'America/Mexico_City'
    )::date < $3::date
)

            GROUP BY
                c.compra_id,
                c.cantidad,
                c.precio_normal,
                c.precio_final,
                c.ahorro
        ),

        movimientos AS (
            SELECT
                cantidad,
                precio_normal,
                precio_final,
                ahorro,
                pagada,
                comision
            FROM compras
            WHERE registradas = cantidad

            UNION ALL

            SELECT
                1 AS cantidad,
                50 AS precio_normal,
                50 AS precio_final,
                0 AS ahorro,
                q.pagada,
                10 AS comision

            FROM quinielas q

WHERE (
    $2::date IS NULL
    OR q.fecha_registro::date >= $2::date
)

AND (
    $3::date IS NULL
    OR q.fecha_registro::date < $3::date
)

AND NOT EXISTS (
                SELECT 1
                FROM compras_quinielas_envios ce
                INNER JOIN compras_quinielas c
                    ON c.compra_id = ce.compra_id
                WHERE ce.envio_id = q.envio_id
                  AND c.jornada = q.jornada
            )
        )

        SELECT
            COUNT(*) AS total_compras,

            COALESCE(SUM(cantidad), 0)
                AS total_quinielas,

            COALESCE(SUM(
                CASE WHEN pagada THEN cantidad ELSE 0 END
            ), 0) AS quinielas_pagadas,

            COALESCE(SUM(
                CASE WHEN NOT pagada THEN cantidad ELSE 0 END
            ), 0) AS quinielas_pendientes,

            COALESCE(SUM(precio_normal), 0)
                AS importe_original,

            COALESCE(SUM(precio_final), 0)
                AS recaudacion_prevista,

            COALESCE(SUM(
                CASE WHEN pagada THEN precio_final ELSE 0 END
            ), 0) AS ingresos_recibidos,

            COALESCE(SUM(
                CASE WHEN NOT pagada THEN precio_final ELSE 0 END
            ), 0) AS ingresos_pendientes,

            COALESCE(SUM(comision), 0)
                AS comision_prevista,

            COALESCE(SUM(
                CASE WHEN pagada THEN comision ELSE 0 END
            ), 0) AS comision_generada,

            COALESCE(SUM(
                CASE WHEN NOT pagada THEN comision ELSE 0 END
            ), 0) AS comision_pendiente,

            COALESCE(SUM(precio_final - comision), 0)
                AS bolsa_prevista,

            COALESCE(SUM(
                CASE
                    WHEN pagada THEN precio_final - comision
                    ELSE 0
                END
            ), 0) AS fondo_premios_recaudado,

            COALESCE(SUM(ahorro), 0)
                AS descuentos_otorgados,

            COUNT(*) FILTER (WHERE ahorro > 0)
                AS compras_promocionales,

            COUNT(*) FILTER (WHERE ahorro = 0)
                AS compras_normales,

            COALESCE(SUM(
                CASE WHEN ahorro > 0 THEN cantidad ELSE 0 END
            ), 0) AS quinielas_promocionales,

            (
                SELECT COUNT(*)
                FROM compras
                WHERE registradas <> cantidad
            ) AS compras_inconsistentes

                FROM movimientos
    `, [jornada, desde, hasta]);

    const resumen = resultado.rows[0];

    return {
                jornada: jornada === null ? null : Number(jornada),
        desde,
        hasta,

        ...Object.fromEntries(
            Object.entries(resumen).map(
                ([clave, valor]) => [clave, Number(valor) || 0]
            )
        )
    };
}


async function calcularBolsaPremios(jornada) {

  const compras = await pool.query(`
    SELECT
      COALESCE(SUM(precio_final), 0) AS recaudado,

      COALESCE(SUM(
    ROUND(precio_final * 0.20, 2)
    ), 0) AS administracion

    FROM compras_quinielas
    WHERE jornada = $1
  `, [jornada]);

  const anteriores = await pool.query(`
    SELECT COUNT(DISTINCT pr.envio_id) AS total
    FROM predicciones pr
    LEFT JOIN compras_quinielas_envios ce
      ON ce.envio_id = pr.envio_id
    WHERE pr.jornada = $1
      AND ce.envio_id IS NULL
  `, [jornada]);

  const totalAnteriores = Number(anteriores.rows[0].total) || 0;

  const recaudado = Math.round((
    Number(compras.rows[0].recaudado) +
    totalAnteriores * 50
  ) * 100) / 100;

  const administracion = Math.round((
    Number(compras.rows[0].administracion) +
    totalAnteriores * 10
  ) * 100) / 100;

  const bolsaPremios = Math.round(
    (recaudado - administracion) * 100
  ) / 100;

  return {
    recaudado,
    administracion,
    bolsaPremios
  };
}


async function calcularPrecioPromocional(cantidad, db = pool) {

  const cantidadQuinielas = Number(cantidad);

  if (
    !Number.isSafeInteger(cantidadQuinielas) ||
    cantidadQuinielas < 1 ||
    cantidadQuinielas > 1000
  ) {
    throw new Error("Cantidad de quinielas no válida");
  }

  const precioNormal =
    cantidadQuinielas * PRECIO_BASE_QUINIELA;

   const resultado = await db.query(`
    SELECT *
    FROM promociones
    WHERE habilitada = TRUE
      AND inicio <= NOW()
      AND fin > NOW()
    ORDER BY id DESC
  `);

  let mejorPrecio = precioNormal;
  let mejorPromocion = null;

  for (const promo of resultado.rows) {

    let precioCalculado = precioNormal;

    // =====================================
    // DESCUENTO POR PORCENTAJE
    // =====================================

    if (promo.tipo === "porcentaje") {

      const minimo = Number(promo.cantidad_min);
      const descuento = Number(promo.descuento);

      if (
        cantidadQuinielas >= minimo &&
        descuento > 0 &&
        descuento <= 100
      ) {

        precioCalculado =
          precioNormal * (1 - descuento / 100);

      }
    }

    // =====================================
    // PRECIO ESPECIAL POR PAQUETE
    // =====================================

    if (promo.tipo === "paquete") {

      const cantidadPaquete =
        Number(promo.cantidad_paquete);

      const precioPaquete =
        Number(promo.precio_paquete);

      if (
        Number.isInteger(cantidadPaquete) &&
        cantidadPaquete >= 1 &&
        Number.isFinite(precioPaquete) &&
        precioPaquete >= 0 &&
        cantidadQuinielas >= cantidadPaquete
      ) {

        const paquetesCompletos =
          Math.floor(cantidadQuinielas / cantidadPaquete);

        const quinielasRestantes =
          cantidadQuinielas % cantidadPaquete;

        precioCalculado =
          paquetesCompletos * precioPaquete +
          quinielasRestantes * PRECIO_BASE_QUINIELA;

      }
    }

    // Redondear a centavos
    precioCalculado =
      Math.round((precioCalculado + Number.EPSILON) * 100) / 100;

    // Elegir la promoción que más ahorre
    if (precioCalculado < mejorPrecio) {

      mejorPrecio = precioCalculado;

      mejorPromocion = {
        id: promo.id,
        nombre: promo.nombre,
        tipo: promo.tipo
      };

    }
  }

  return {
    cantidad: cantidadQuinielas,
    precio_unitario: PRECIO_BASE_QUINIELA,
    precio_normal: precioNormal,
    precio_final: mejorPrecio,
    ahorro: Math.round(
      (precioNormal - mejorPrecio) * 100
    ) / 100,
    promocion: mejorPromocion
  };
}

// ==========================================
// 🎁 PROMOCIONES VIGENTES PARA EL INDEX
// ==========================================

app.get('/promociones/activas', async (req, res) => {
  try {

    const resultado = await pool.query(`
      SELECT
        id,
        nombre,
        tipo,
        descuento,
        cantidad_min,
        cantidad_paquete,
        precio_paquete,
        fin
      FROM promociones
      WHERE habilitada = TRUE
        AND inicio <= NOW()
        AND fin > NOW()
      ORDER BY id DESC
    `);

    res.set('Cache-Control', 'no-store');

    res.json(resultado.rows);

  } catch (error) {

    console.error(
      'Error consultando promociones activas:',
      error
    );

    res.status(500).json({
      error: 'No se pudieron consultar las promociones'
    });

  }
});

// ==========================================
// 🎁 CONSULTAR PRECIO PROMOCIONAL
// ==========================================

app.get("/promocion/precio", async (req, res) => {

  try {

    const cantidad = Number(req.query.cantidad);

    const resultado =
      await calcularPrecioPromocional(cantidad);

    res.set("Cache-Control", "no-store");

    res.json({
      ok: true,
      ...resultado
    });

  } catch (error) {

    console.error(
      "❌ Error calculando promoción:",
      error
    );

    if (error.message === "Cantidad de quinielas no válida") {
      return res.status(400).json({
        ok: false,
        error: error.message
      });
    }

    res.status(500).json({
      ok: false,
      error: "No fue posible calcular el precio"
    });

  }

});


// 🔥 INIT DB + ÍNDICES
async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      nombre TEXT UNIQUE NOT NULL
    );
  `);

  await pool.query(`
  ALTER TABLE users
  ADD COLUMN IF NOT EXISTS telefono TEXT;
`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS partidos (
    id SERIAL PRIMARY KEY,
    local TEXT,
    visitante TEXT,
    fecha TIMESTAMP,
    logo_local TEXT,
    logo_visitante TEXT,
    goles_local INTEGER,
    goles_visitante INTEGER,
    jornada INTEGER,
    orden INTEGER NOT NULL,
    liga TEXT
);
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS predicciones (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      partido_id INTEGER REFERENCES partidos(id) ON DELETE CASCADE,
      goles_local INTEGER,
      goles_visitante INTEGER,
      jornada INTEGER
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS campeones (
      id SERIAL PRIMARY KEY,
      jornada INTEGER,
      nombre TEXT,
      puntos INTEGER
    );
  `);

  // 🔥 Agregar estado de pago si aún no existe
await pool.query(`
  ALTER TABLE predicciones
  ADD COLUMN IF NOT EXISTS estado_pago TEXT DEFAULT 'Pendiente';
`);

// 🏆 Columnas necesarias para las quinielas
await pool.query(`
  ALTER TABLE predicciones
  ADD COLUMN IF NOT EXISTS envio_id TEXT,
  ADD COLUMN IF NOT EXISTS telefono TEXT,
  ADD COLUMN IF NOT EXISTS fecha_envio TIMESTAMP;
`);


  // ==========================================
  // 🎟️ SISTEMA DE FOLIOS ÚNICOS DE QUINIELAS
  // ==========================================

  await pool.query(`
    CREATE TABLE IF NOT EXISTS quinielas_folios (
      id BIGSERIAL PRIMARY KEY,
      jornada INTEGER NOT NULL,
      envio_id TEXT NOT NULL,
      folio TEXT NOT NULL UNIQUE,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      UNIQUE (jornada, envio_id)
    );
  `);

  console.log("🎟️ Sistema de folios únicos preparado");


  // ==========================================
  // 🎟️ ASIGNAR FOLIOS A QUINIELAS EXISTENTES
  // ==========================================

  const quinielasSinFolio = await pool.query(`
    SELECT DISTINCT
      p.jornada,
      p.envio_id
    FROM predicciones p
    LEFT JOIN quinielas_folios f
      ON f.jornada = p.jornada
      AND f.envio_id = p.envio_id
    WHERE f.id IS NULL
      AND p.jornada > 0
      AND p.envio_id IS NOT NULL
      AND TRIM(p.envio_id) <> ''
    ORDER BY p.jornada, p.envio_id
  `);

  let foliosAsignados = 0;

  for (const quiniela of quinielasSinFolio.rows) {

    await obtenerOCrearFolio(
      quiniela.jornada,
      quiniela.envio_id
    );

    foliosAsignados++;
  }

  console.log(
    `🎟️ Folios asignados a quinielas existentes: ${foliosAsignados}`
  );




  // ⚡ performance
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_partidos_jornada ON partidos(jornada);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_predicciones_jornada ON predicciones(jornada);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_users_nombre ON users(nombre);`);


  // ==========================================
  // 🎁 PROMOCIONES - QUINIELAS EL INGE
  // ==========================================

  await pool.query(`
    CREATE TABLE IF NOT EXISTS promociones (
      id SERIAL PRIMARY KEY,
      nombre TEXT NOT NULL,
      tipo TEXT NOT NULL
        CHECK (tipo IN ('porcentaje', 'paquete')),

      descuento NUMERIC(5,2) DEFAULT 0,
      cantidad_min INTEGER DEFAULT 1,
      cantidad_paquete INTEGER,
      precio_paquete NUMERIC(10,2),

      inicio TIMESTAMPTZ NOT NULL,
      fin TIMESTAMPTZ NOT NULL,

      habilitada BOOLEAN DEFAULT TRUE,
      fecha_creacion TIMESTAMPTZ DEFAULT NOW(),

      CONSTRAINT promocion_fechas_validas
        CHECK (fin > inicio),

      CONSTRAINT promocion_descuento_valido
        CHECK (descuento >= 0 AND descuento <= 100),

      CONSTRAINT promocion_cantidad_valida
        CHECK (cantidad_min >= 1),

      CONSTRAINT promocion_paquete_valido
        CHECK (
          cantidad_paquete IS NULL
          OR cantidad_paquete >= 1
        ),

      CONSTRAINT promocion_precio_valido
        CHECK (
          precio_paquete IS NULL
          OR precio_paquete >= 0
        )
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_promociones_vigencia
    ON promociones (habilitada, inicio, fin);
  `);


  // ==========================================
  // 💰 REGISTRO DE IMPORTES POR COMPRA
  // ==========================================

  await pool.query(`
    CREATE TABLE IF NOT EXISTS compras_quinielas (
      id BIGSERIAL PRIMARY KEY,
      compra_id TEXT UNIQUE NOT NULL,
      jornada INTEGER NOT NULL,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      cantidad INTEGER NOT NULL CHECK (cantidad > 0),
      precio_normal NUMERIC(12,2) NOT NULL,
      precio_final NUMERIC(12,2) NOT NULL,
      ahorro NUMERIC(12,2) NOT NULL DEFAULT 0,
      promocion_id INTEGER REFERENCES promociones(id) ON DELETE SET NULL,
      promocion_nombre TEXT,
      fecha_compra TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS compras_quinielas_envios (
      compra_id TEXT NOT NULL
        REFERENCES compras_quinielas(compra_id) ON DELETE CASCADE,
      envio_id TEXT PRIMARY KEY NOT NULL
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_compras_quinielas_jornada
    ON compras_quinielas(jornada);
  `);

  // ==========================================
// 💰 PANEL FINANCIERO - FECHA DE PAGO
// ==========================================

await pool.query(`
    ALTER TABLE predicciones
    ADD COLUMN IF NOT EXISTS fecha_pago TIMESTAMPTZ;
`);

await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_predicciones_fecha_pago
    ON predicciones(fecha_pago);
`);

console.log("💰 Estructura financiera preparada");


// ==========================================
// 🏆 PANEL FINANCIERO - CONTROL DE PREMIOS
// ==========================================

await pool.query(`
    CREATE TABLE IF NOT EXISTS finanzas_premios (
        id BIGSERIAL PRIMARY KEY,

        jornada INTEGER NOT NULL
            CHECK (jornada > 0),

        lugar INTEGER NOT NULL
            CHECK (lugar > 0),

        beneficiario TEXT NOT NULL,

        folio TEXT,

        monto NUMERIC(12,2) NOT NULL
            CHECK (monto > 0),

        estado TEXT NOT NULL DEFAULT 'Pendiente'
            CHECK (
                estado IN (
                    'Pendiente',
                    'Entregado',
                    'Cancelado'
                )
            ),

        metodo_pago TEXT,

        referencia_pago TEXT,

        observaciones TEXT,

        fecha_registro TIMESTAMPTZ NOT NULL
            DEFAULT NOW(),

        fecha_entrega TIMESTAMPTZ,

        actualizado_en TIMESTAMPTZ NOT NULL
            DEFAULT NOW(),

        CHECK (
            (estado = 'Entregado' AND fecha_entrega IS NOT NULL)
            OR
            (estado <> 'Entregado' AND fecha_entrega IS NULL)
        )
    );
`);

await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_finanzas_premios_jornada
    ON finanzas_premios(jornada);
`);

await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_finanzas_premios_estado
    ON finanzas_premios(estado);
`);

await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_finanzas_premios_entrega
    ON finanzas_premios(fecha_entrega);
`);

console.log("🏆 Control financiero de premios preparado");

  // ==========================================
  // 🏆 LIGUILLA EL INGE - GRUPO 1
  // ==========================================

  await pool.query(`
    CREATE TABLE IF NOT EXISTS liguilla_grupos (
      id INTEGER PRIMARY KEY,
      nombre TEXT NOT NULL,
      cupos INTEGER NOT NULL DEFAULT 8
        CHECK (cupos = 8),
      precio NUMERIC(10,2) NOT NULL DEFAULT 200
        CHECK (precio = 200),
      premio NUMERIC(10,2) NOT NULL DEFAULT 1600
        CHECK (premio = 1600),
      estado TEXT NOT NULL DEFAULT 'preparacion'
        CHECK (estado IN (
          'preparacion',
          'abierto',
          'cerrado',
          'sorteado',
          'finalizado'
        )),
      creado_en TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await pool.query(`
    INSERT INTO liguilla_grupos
      (id, nombre, cupos, precio, premio)
    VALUES
      (1, 'Liguilla El Inge - Grupo 1', 8, 200, 1600)
    ON CONFLICT (id) DO NOTHING;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS liguilla_participantes (
      id BIGSERIAL PRIMARY KEY,
      grupo_id INTEGER NOT NULL
        REFERENCES liguilla_grupos(id),
      folio TEXT UNIQUE NOT NULL,
      nombre TEXT NOT NULL,
      telefono TEXT NOT NULL,
      estado_pago TEXT NOT NULL DEFAULT 'pendiente'
        CHECK (estado_pago IN (
          'pendiente',
          'aprobado',
          'rechazado'
        )),
      comprobante_clave TEXT,
      equipo_id INTEGER,
      creado_en TIMESTAMPTZ DEFAULT NOW(),
      aprobado_en TIMESTAMPTZ,
      CHECK (
        estado_pago <> 'aprobado'
        OR aprobado_en IS NOT NULL
      )
    );
  `);

  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS
      idx_liguilla_telefono_activo
    ON liguilla_participantes(grupo_id, telefono)
    WHERE estado_pago IN ('pendiente', 'aprobado');
  `);

  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS
      idx_liguilla_equipo_unico
    ON liguilla_participantes(grupo_id, equipo_id)
    WHERE equipo_id IS NOT NULL;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS liguilla_pagos_auditoria (
      id BIGSERIAL PRIMARY KEY,
      participante_id BIGINT NOT NULL
        REFERENCES liguilla_participantes(id),
      estado_anterior TEXT,
      estado_nuevo TEXT NOT NULL,
      registrado_en TIMESTAMPTZ DEFAULT NOW()
    );
  `);


  // ==========================================
  // 🧾 COMPROBANTES DE PAGO - LIGUILLA
  // Almacenamiento privado en PostgreSQL
  // ==========================================

  await pool.query(`
    CREATE TABLE IF NOT EXISTS liguilla_comprobantes (
      id BIGSERIAL PRIMARY KEY,

      participante_id BIGINT NOT NULL UNIQUE
        REFERENCES liguilla_participantes(id)
        ON DELETE CASCADE,

      imagen BYTEA NOT NULL,

      tipo_archivo TEXT NOT NULL
        CHECK (
          tipo_archivo IN (
            'image/jpeg',
            'image/png',
            'image/webp'
          )
        ),

      tamano_bytes INTEGER NOT NULL
        CHECK (
          tamano_bytes > 0
          AND tamano_bytes <= 3145728
        ),

      creado_en TIMESTAMPTZ
        NOT NULL DEFAULT NOW()
    );
  `);

  console.log("🧾 Almacenamiento de comprobantes preparado");


  // ==========================================
  // ⚽ EQUIPOS DE LIGUILLA - GRUPO 1
  // ==========================================

  await pool.query(`
    CREATE TABLE IF NOT EXISTS liguilla_equipos (
      id SERIAL PRIMARY KEY,

      grupo_id INTEGER NOT NULL
        REFERENCES liguilla_grupos(id),

      nombre TEXT NOT NULL,

      logo_url TEXT,

      creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      CONSTRAINT liguilla_equipo_nombre_valido
        CHECK (
          LENGTH(TRIM(nombre)) BETWEEN 2 AND 80
        ),

      CONSTRAINT liguilla_equipo_nombre_unico
        UNIQUE (grupo_id, nombre)
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_liguilla_equipos_grupo
    ON liguilla_equipos(grupo_id);
  `);


  // ==========================================
  // 🎲 REGISTRO DEL SORTEO - LIGUILLA EL INGE
  // ==========================================

  await pool.query(`
    CREATE TABLE IF NOT EXISTS liguilla_sorteos (
      id BIGSERIAL PRIMARY KEY,

      grupo_id INTEGER NOT NULL UNIQUE
        REFERENCES liguilla_grupos(id),

      realizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      algoritmo TEXT NOT NULL DEFAULT 'crypto-shuffle-v1',

      total_participantes INTEGER NOT NULL
        CHECK (total_participantes = 8),

      total_equipos INTEGER NOT NULL
        CHECK (total_equipos = 8)
    );
  `);

  // Cada equipo asignado debe pertenecer al grupo.
  // Una vez sorteado, no se permitirá repetir el sorteo.



  // ==========================================
  // 🔒 INTEGRIDAD DE EQUIPOS Y ASIGNACIONES
  // ==========================================

  // Un equipo debe identificarse por ID y grupo.
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS
      idx_liguilla_equipo_id_grupo
    ON liguilla_equipos(id, grupo_id);
  `);

  // Impedir asignar equipos de otros grupos
  // o equipos que no existan.
  await pool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'fk_liguilla_participante_equipo_grupo'
          AND conrelid =
            'liguilla_participantes'::regclass
      ) THEN
        ALTER TABLE liguilla_participantes
        ADD CONSTRAINT
          fk_liguilla_participante_equipo_grupo
        FOREIGN KEY (equipo_id, grupo_id)
        REFERENCES liguilla_equipos(id, grupo_id)
        ON DELETE RESTRICT;
      END IF;
    END $$;
  `);

  // Un equipo solamente puede estar asignado
  // a un participante con pago aprobado.
  await pool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_liguilla_equipo_pago_aprobado'
          AND conrelid =
            'liguilla_participantes'::regclass
      ) THEN
        ALTER TABLE liguilla_participantes
        ADD CONSTRAINT
          chk_liguilla_equipo_pago_aprobado
        CHECK (
          equipo_id IS NULL
          OR estado_pago = 'aprobado'
        );
      END IF;
    END $$;
  `);

  console.log("🔒 Integridad de asignaciones preparada");


  console.log("🎲 Registro de sorteos preparado");


  console.log("🏆 Base de datos Liguilla preparada");



  console.log("🎁 Sistema de promociones preparado");

  console.log("🔥 DB + índices listos");
}


/* ==========================================
   🏆 LIGUILLA EL INGE
   REGISTRO DE PARTICIPANTES
========================================== */

// Recibir imágenes en memoria, sin guardarlas
// en la carpeta pública del servidor.
const subirComprobanteLiguilla = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 3 * 1024 * 1024,
    files: 1,
    fields: 2,
    parts: 3
  },
  fileFilter: (req, file, cb) => {
    const permitidos = [
      'image/jpeg',
      'image/png',
      'image/webp'
    ];

    if (!permitidos.includes(file.mimetype)) {
      return cb(new Error(
        'Solo se permiten imágenes JPG, PNG o WebP.'
      ));
    }

    cb(null, true);
  }
}).single('comprobante');

// Verificar la firma real del archivo.
function validarImagenLiguilla(buffer, tipo) {
  if (!Buffer.isBuffer(buffer)) return false;

  if (tipo === 'image/jpeg') {
    return buffer.length >= 4 &&
      buffer[0] === 0xFF &&
      buffer[1] === 0xD8 &&
      buffer[2] === 0xFF;
  }

  if (tipo === 'image/png') {
    return buffer.length >= 8 &&
      buffer.subarray(0, 8).equals(
        Buffer.from('89504e470d0a1a0a', 'hex')
      );
  }

  if (tipo === 'image/webp') {
    return buffer.length >= 12 &&
      buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP';
  }

  return false;
}

// Middleware de subida y manejo de errores.
function recibirComprobanteLiguilla(req, res, next) {
  subirComprobanteLiguilla(req, res, error => {
    if (error) {
      return res.status(400).json({
        ok: false,
        error: error.code === 'LIMIT_FILE_SIZE'
          ? 'El comprobante no puede superar 3 MB.'
          : 'No se pudo recibir el comprobante. ' +
            error.message
      });
    }

    next();
  });
}

app.post(
  '/liguilla/inscribir',
  recibirComprobanteLiguilla,
  async (req, res) => {

    const nombre = typeof req.body?.nombre === 'string'
      ? req.body.nombre.trim().replace(/\s+/g, ' ')
      : '';

    const telefono = typeof req.body?.telefono === 'string'
      ? req.body.telefono.trim()
      : '';

    if (nombre.length < 2 || nombre.length > 80) {
      return res.status(400).json({
        ok: false,
        error: 'Escribe un nombre válido.'
      });
    }

    // Primera versión: números mexicanos de 10 dígitos.
    if (!/^\d{10}$/.test(telefono)) {
      return res.status(400).json({
        ok: false,
        error: 'Ingresa un WhatsApp mexicano de 10 dígitos.'
      });
    }

    if (!req.file) {
      return res.status(400).json({
        ok: false,
        error: 'Debes adjuntar tu comprobante.'
      });
    }

    if (!validarImagenLiguilla(
      req.file.buffer,
      req.file.mimetype
    )) {
      return res.status(400).json({
        ok: false,
        error: 'El archivo no es una imagen válida.'
      });
    }

    let client;

    try {
      client = await pool.connect();
      await client.query('BEGIN');

      // Bloquear el grupo mientras se asigna el cupo.
      // Esto evita inscripciones simultáneas que
      // excedan los ocho lugares.
      const grupoResultado = await client.query(`
        SELECT id, cupos, estado
        FROM liguilla_grupos
        WHERE id = 1
        FOR UPDATE
      `);

      if (!grupoResultado.rows.length) {
        await client.query('ROLLBACK');

        return res.status(404).json({
          ok: false,
          error: 'Grupo no encontrado.'
        });
      }

      const grupo = grupoResultado.rows[0];

      if (grupo.estado !== 'abierto') {
        await client.query('ROLLBACK');

        return res.status(403).json({
          ok: false,
          error: 'Las inscripciones aún no están abiertas.'
        });
      }

      const cuposResultado = await client.query(`
        SELECT COUNT(*)::INTEGER AS ocupados
        FROM liguilla_participantes
        WHERE grupo_id = 1
          AND estado_pago IN ('pendiente', 'aprobado')
      `);

      const ocupados = cuposResultado.rows[0].ocupados;

      if (ocupados >= grupo.cupos) {
        await client.query('ROLLBACK');

        return res.status(409).json({
          ok: false,
          error: 'Los ocho lugares están ocupados.'
        });
      }

      // Folio aleatorio, difícil de adivinar.
      const folio = 'LIG1-' +
        crypto.randomBytes(12)
          .toString('hex')
          .toUpperCase();

      const participante = await client.query(`
        INSERT INTO liguilla_participantes (
          grupo_id,
          folio,
          nombre,
          telefono,
          estado_pago
        )
        VALUES (1, $1, $2, $3, 'pendiente')
        RETURNING id, folio
      `, [folio, nombre, telefono]);

      const participanteId = participante.rows[0].id;

      // Guardar el comprobante en PostgreSQL.
      await client.query(`
        INSERT INTO liguilla_comprobantes (
          participante_id,
          imagen,
          tipo_archivo,
          tamano_bytes
        )
        VALUES ($1, $2, $3, $4)
      `, [
        participanteId,
        req.file.buffer,
        req.file.mimetype,
        req.file.size
      ]);

      await client.query(`
        UPDATE liguilla_participantes
        SET comprobante_clave = $1
        WHERE id = $2
      `, [
        'postgresql:' + participanteId,
        participanteId
      ]);

      await client.query(`
        INSERT INTO liguilla_pagos_auditoria (
          participante_id,
          estado_anterior,
          estado_nuevo
        )
        VALUES ($1, NULL, 'pendiente')
      `, [participanteId]);

      await client.query('COMMIT');

      res.set('Cache-Control', 'no-store');

      return res.status(201).json({
        ok: true,
        mensaje: 'Solicitud recibida correctamente.',
        folio,
        estado_pago: 'pendiente',
        precio: 200,
        aviso: 'Tu lugar está pendiente de validar el pago.'
      });

    } catch (error) {
      if (client) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          console.error('Error al revertir:', rollbackError);
        }
      }

      if (error.code === '23505') {
        return res.status(409).json({
          ok: false,
          error: 'Ya existe una inscripción activa con este WhatsApp.'
        });
      }

      console.error('Error de inscripción Liguilla:', error);

      return res.status(500).json({
        ok: false,
        error: 'No se pudo registrar la solicitud.'
      });

    } finally {
      if (client) client.release();
    }
  }
);


/* ==========================================
   🏆 LIGUILLA EL INGE
   CONSULTA PÚBLICA - GRUPO 1
========================================== */

app.get('/liguilla/grupo/1', async (req, res) => {
  try {
    const resultado = await pool.query(`
      SELECT
        g.id,
        g.nombre,
        g.cupos,
        g.precio,
        g.premio,
        g.estado,
        COUNT(p.id) FILTER (
          WHERE p.estado_pago = 'aprobado'
        )::INTEGER AS confirmados,
        COUNT(p.id) FILTER (
          WHERE p.estado_pago = 'pendiente'
        )::INTEGER AS pendientes
      FROM liguilla_grupos g
      LEFT JOIN liguilla_participantes p
        ON p.grupo_id = g.id
      WHERE g.id = 1
      GROUP BY
        g.id, g.nombre, g.cupos,
        g.precio, g.premio, g.estado
    `);

    if (!resultado.rows.length) {
      return res.status(404).json({
        ok: false,
        error: 'Grupo no encontrado'
      });
    }

    const grupo = resultado.rows[0];

    const confirmados = Number(grupo.confirmados);
    const pendientes = Number(grupo.pendientes);

    res.set('Cache-Control', 'no-store');

    return res.json({
      ok: true,
      grupo: {
        id: grupo.id,
        nombre: grupo.nombre,
        cupos: grupo.cupos,
        precio: Number(grupo.precio),
        premio: Number(grupo.premio),
        estado: grupo.estado,
        confirmados,
        pendientes,
        disponibles: Math.max(
          0,
          grupo.cupos - confirmados - pendientes
        )
      }
    });

  } catch (error) {
    console.error('Error consultando Liguilla:', error);

    return res.status(500).json({
      ok: false,
      error: 'No se pudo consultar el grupo'
    });
  }
});


// ==========================================
// 🔒 BLOQUEO CENTRALIZADO DE JORNADAS
// ==========================================

async function jornadaBloqueada(jornada, db = pool) {

    const estado =
        await obtenerEstadoCierreJornada(
            jornada,
            db
        );

    return estado.bloqueada;

}

async function obtenerCampeon(jornada) {

    const client = await pool.connect();

    try {

        await client.query("BEGIN");

        const partidos = await client.query(`
            SELECT goles_local, goles_visitante
            FROM partidos
            WHERE jornada = $1
            ORDER BY id
            FOR SHARE
        `, [jornada]);

        const pendientes = partidos.rows.some(p =>
            p.goles_local == null ||
            p.goles_visitante == null
        );

        const tabla = await fetchTabla(jornada, client);

        let resultado = [];

        if (tabla.length) {

            const maxPuntos = tabla[0].puntos;

            resultado = tabla.filter(
                u => u.puntos === maxPuntos
            );

            for (const jugador of resultado) {

                if (!pendientes) {

                    await client.query(`
                        INSERT INTO campeones
                        (jornada, nombre, puntos)
                        VALUES ($1,$2,$3)
                        ON CONFLICT (jornada,nombre)
                        DO NOTHING
                    `, [
                        jornada,
                        jugador.nombre,
                        jugador.puntos
                    ]);

                }

                jugador.estado =
                    pendientes ? "lider" : "campeon";

            }

        }

        await client.query("COMMIT");

        return resultado;

    } catch (error) {

        await client.query("ROLLBACK").catch(() => {});

        throw error;

    } finally {

        client.release();

    }

}

// 🔥 JORNADAS
app.get('/jornadas', async (req, res) => {
  const result = await pool.query(
    `SELECT DISTINCT jornada FROM partidos ORDER BY jornada`
  );
  res.json(result.rows);
});


// 🔥 PARTIDOS
app.get('/partidos', async (req, res) => {
  try {

    const { jornada } = req.query;

    const result = await pool.query(`
      SELECT
        id,
        local,
        visitante,
        fecha,
        logo_local,
        logo_visitante,
        goles_local,
        goles_visitante,
        jornada,
        liga
      FROM partidos
      WHERE jornada = $1
      ORDER BY orden
    `, [jornada]);

    result.rows.forEach(p => {
      p.fecha = moment
        .tz(p.fecha, "YYYY-MM-DD HH:mm:ss", "America/Mexico_City")
        .format("YYYY-MM-DD HH:mm");
    });

    res.json(result.rows);

  } catch (err) {
    console.error(err);
    res.status(500).json({
      error: "Error obteniendo partidos"
    });
  }
});


app.get('/check-user', async (req, res) => {
  const { nombre, jornada } = req.query;

  const r = await pool.query(
    `SELECT COUNT(*) FROM users WHERE nombre=$1`,
    [nombre]
  );

  res.json({
    existe: parseInt(r.rows[0].count) > 0
  });
});




app.post('/guardar', async (req, res) => {
  let { nombre, telefono, jornada, pronosticos } = req.body || {};

  // Validar el nombre antes de utilizar trim()
  if (typeof nombre !== "string" || nombre.trim().length < 2) {
    return res.status(400).json({
      ok: false,
      error: "Escribe un nombre válido."
    });
  }

  nombre = nombre.trim();

  const llaveEnvio = `${nombre.toLowerCase()}-${jornada}`;


if (enviosEnProceso.has(llaveEnvio)) {
  return res.status(429).json({
    error: "Tu quiniela ya se está procesando, espera un momento."
  });
}

enviosEnProceso.add(llaveEnvio);

  const envioId = Date.now().toString() + "_" + Math.random().toString(36).substring(2,8);

  const fechaEnvio = moment
  .tz("America/Mexico_City")
  .format("YYYY-MM-DD HH:mm:ss");
  
let client;

  try {
    
if (
  !Number.isInteger(Number(jornada)) ||
  Number(jornada) < 1 ||
  !Array.isArray(pronosticos)
) {
  return res.status(400).json({
    error: "La jornada o los pronósticos no son válidos."
  });
}

// Consultar los partidos registrados en la jornada
const partidosResult = await pool.query(
  `SELECT id FROM partidos WHERE jornada = $1`,
  [jornada]
);

const idsValidos = new Set(
  partidosResult.rows.map(p => Number(p.id))
);

// Verificar que se capturen todos los partidos
if (
  idsValidos.size === 0 ||
  pronosticos.length !== idsValidos.size
) {
  return res.status(400).json({
    error: "Debes completar todos los partidos de la jornada."
  });
}

const idsUsados = new Set();

for (const p of pronosticos) {
  if (!p || typeof p !== "object") {
    return res.status(400).json({
      error: "Pronóstico inválido."
    });
  }

  const partidoId = Number(p.partido_id);

  if (
    !idsValidos.has(partidoId) ||
    idsUsados.has(partidoId)
  ) {
    return res.status(400).json({
      error: "Hay partidos incorrectos o repetidos."
    });
  }

  if (
    p.local === "" || p.local == null ||
    p.visitante === "" || p.visitante == null
  ) {
    return res.status(400).json({
      error: "Debes llenar todos los marcadores."
    });
  }

  const gl = Number(p.local);
  const gv = Number(p.visitante);

  if (
    !Number.isInteger(gl) ||
    !Number.isInteger(gv) ||
    gl < 0 || gv < 0 ||
    gl > 20 || gv > 20
  ) {
    return res.status(400).json({
      error: "Los marcadores deben ser números entre 0 y 20."
    });
  }

  idsUsados.add(partidoId);
}

client = await pool.connect();

await client.query("BEGIN");

// 🔒 Sincronizar registro con el control de cierre

await client.query(`
    SELECT pg_advisory_xact_lock(
        72601,
        $1::INTEGER
    )
`, [Number(jornada)]);

// Verificar el estado real de la semana

if (await jornadaBloqueada(jornada, client)) {

    await client.query("ROLLBACK");

    return res.status(403).json({
        error: "Jornada cerrada"
    });

}      
   
const usuarioResult = await client.query(
  `INSERT INTO users (nombre, telefono)
   VALUES ($1, $2)
   ON CONFLICT (nombre) DO NOTHING
   RETURNING id`,
  [nombre, telefono]
);

let userId;

if (usuarioResult.rows.length > 0) {
  userId = usuarioResult.rows[0].id;
} else {
  const usuarioExistente = await client.query(
    `SELECT id FROM users WHERE nombre = $1`,
    [nombre]
  );

  userId = usuarioExistente.rows[0].id;
}
 

// 🔥 validar si ya mandó EXACTfAMENTE lo mismo
const existentes = await client.query(
  `SELECT envio_id
   FROM predicciones pr
   JOIN users u ON pr.user_id = u.id
   WHERE u.nombre = $1 AND pr.jornada = $2
   GROUP BY envio_id`,
  [nombre, jornada]
);

for (let envio of existentes.rows) {
  const rows = await client.query(
    `SELECT partido_id,
            goles_local,
            goles_visitante
     FROM predicciones
     WHERE envio_id = $1
     ORDER BY partido_id`,
    [envio.envio_id]
  );

 
const viejo = JSON.stringify(
  rows.rows
    .map(x => ({
      partido_id: Number(x.partido_id),
      local: Number(x.goles_local),
      visitante: Number(x.goles_visitante)
    }))
    .sort((a, b) => a.partido_id - b.partido_id)
);



const nuevo = JSON.stringify(
  [...pronosticos]
    .sort((a, b) => a.partido_id - b.partido_id)
    .map(x => ({
      partido_id: x.partido_id,
      local: x.local === "" ? null : parseInt(x.local),
      visitante: x.visitante === "" ? null : parseInt(x.visitante)
    }))
);


if (viejo === nuevo) {
  await client.query("ROLLBACK");

  return res.status(400).json({
    error: "Ya enviaste los mismos resultados, captura una quiniela distinta."
  });
}

}

    // 🔥 FIX AQUÍ (error de integer "")
    for (let p of pronosticos) {

  const goles_local = p.local === "" ? null : parseInt(p.local);
  const goles_visitante = p.visitante === "" ? null : parseInt(p.visitante);

 await client.query(`
    INSERT INTO predicciones
(
  user_id,
  partido_id,
  goles_local,
  goles_visitante,
  jornada,
  envio_id,
  telefono,
  estado_pago,
  fecha_envio
)
VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
`, [
    userId,
    p.partido_id,
    goles_local,
    goles_visitante,
    jornada,
    envioId,
    telefono,
    "Pendiente",
    fechaEnvio
]);
}


    // ==========================================
    // 🎁 REGISTRAR PRECIO DE QUINIELA INDIVIDUAL
    // ==========================================

    const precioCompra = await calcularPrecioPromocional(1, client);

  
const compraId =
  Date.now().toString() +
  "_COMPRA_" +
  require("crypto").randomBytes(8).toString("hex");


    await client.query(`
      INSERT INTO compras_quinielas (
        compra_id,
        jornada,
        user_id,
        cantidad,
        precio_normal,
        precio_final,
        ahorro,
        promocion_id,
        promocion_nombre
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
    `, [
      compraId,
      Number(jornada),
      userId,
      1,
      precioCompra.precio_normal,
      precioCompra.precio_final,
      precioCompra.ahorro,
      precioCompra.promocion?.id ?? null,
      precioCompra.promocion?.nombre ?? null
    ]);

    await client.query(`
      INSERT INTO compras_quinielas_envios (
        compra_id,
        envio_id
      )
      VALUES ($1,$2)
    `, [
      compraId,
      envioId
    ]);



// 🎟️ Generar folio único de participación
const folio = await obtenerOCrearFolio(
    jornada,
    envioId,
    client
);

await client.query("COMMIT");

res.json({
    ok: true,
    compra_id: compraId,
    cantidad: 1,
    precio_normal: precioCompra.precio_normal,
    total: precioCompra.precio_final,
    ahorro: precioCompra.ahorro,
    promocion: precioCompra.promocion,
    envio_id: envioId,
    folio: folio
});


} catch (err) {

  if (client) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("Error al revertir transacción:", rollbackError);
    }
  }

  console.error("Error al guardar quiniela:", err);

  res.status(500).json({
    ok: false,
    error: "No se pudo guardar la quiniela. Intenta nuevamente."
  });

} finally {

  if (client) {
    client.release();
  }

  enviosEnProceso.delete(llaveEnvio);

}
});


// ==========================================
// 🏆 GUARDAR VARIAS QUINIELAS
// ==========================================

app.post("/guardar-multiples", async (req, res) => {
  const {
  nombre,
  telefono,
  jornada,
  quinielas
} = req.body || {};

  const nombreLimpio = typeof nombre === "string" ? nombre.trim() : "";
  const telefonoLimpio = String(telefono ?? "").trim();
  const jornadaNumero = Number(jornada);

  if (
    nombreLimpio.length < 2 ||
    !/^\d{10}$/.test(telefonoLimpio) ||
    !Number.isInteger(jornadaNumero) ||
    jornadaNumero < 1 ||
    !Array.isArray(quinielas) ||
    quinielas.length === 0 ||
    quinielas.length > 1000
  ) {
    return res.status(400).json({
      ok: false,
      error: "Verifica tu nombre, teléfono, jornada y quinielas."
    });
  }

  const llaveEnvio = `${nombreLimpio.toLowerCase()}-${jornadaNumero}`;

  if (enviosEnProceso.has(llaveEnvio)) {
    return res.status(429).json({
      ok: false,
      error: "Ya estamos procesando tus quinielas."
    });
  }

  enviosEnProceso.add(llaveEnvio);

  let client;

  try {
    client = await pool.connect();

await client.query("BEGIN");

// 🔒 Sincronizar compra con el control de cierre

await client.query(`
    SELECT pg_advisory_xact_lock(
        72601,
        $1::INTEGER
    )
`, [jornadaNumero]);

// Verificar el estado real de la semana

if (await jornadaBloqueada(jornadaNumero, client)) {

    await client.query("ROLLBACK");

    return res.status(403).json({
        ok: false,
        error: "La jornada ya está cerrada."
    });

}

    const partidosResult = await client.query(
      `SELECT id FROM partidos
       WHERE jornada = $1
       ORDER BY id`,
      [jornadaNumero]
    );

    const idsValidos = partidosResult.rows.map(p => Number(p.id));

    if (!idsValidos.length) {
      throw new Error("La jornada no tiene partidos registrados.");
    }

    const firmas = new Set();
    const quinielasNormalizadas = [];

    for (const quiniela of quinielas) {
      if (!Array.isArray(quiniela) || quiniela.length !== idsValidos.length) {
        throw new Error("Cada quiniela debe incluir todos los partidos.");
      }

      const pronosticos = [];
      const idsUsados = new Set();

      for (const p of quiniela) {
        const partidoId = Number(p.partido_id);
        const local = p.local;
        const visitante = p.visitante;

        if (
          !idsValidos.includes(partidoId) ||
          idsUsados.has(partidoId)
        ) {
          throw new Error("Hay partidos incorrectos o repetidos.");
        }

        if (
          local === "" || local == null ||
          visitante === "" || visitante == null
        ) {
          throw new Error("Debes completar todos los marcadores.");
        }

        const gl = Number(local);
        const gv = Number(visitante);

        if (
          !Number.isInteger(gl) ||
          !Number.isInteger(gv) ||
          gl < 0 || gv < 0 ||
          gl > 20 || gv > 20
        ) {
          throw new Error("Los marcadores deben estar entre 0 y 20.");
        }

        idsUsados.add(partidoId);

        pronosticos.push({
          partido_id: partidoId,
          local: gl,
          visitante: gv
        });
      }

      pronosticos.sort((a, b) => a.partido_id - b.partido_id);

      const firma = JSON.stringify(pronosticos);

      if (firmas.has(firma)) {
        throw new Error("No puedes registrar quinielas idénticas.");
      }

      firmas.add(firma);
      quinielasNormalizadas.push(pronosticos);
    }

    const usuarioResult = await client.query(
      `INSERT INTO users (nombre, telefono)
       VALUES ($1, $2)
       ON CONFLICT (nombre)
       DO UPDATE SET telefono = EXCLUDED.telefono
       RETURNING id`,
      [nombreLimpio, telefonoLimpio]
    );

    const userId = usuarioResult.rows[0].id;

    const existentes = await client.query(
      `SELECT envio_id, partido_id, goles_local, goles_visitante
       FROM predicciones
       WHERE user_id = $1 AND jornada = $2
       ORDER BY envio_id, partido_id`,
      [userId, jornadaNumero]
    );

    const grupos = new Map();

    for (const p of existentes.rows) {
      if (!grupos.has(p.envio_id)) grupos.set(p.envio_id, []);

      grupos.get(p.envio_id).push({
        partido_id: Number(p.partido_id),
        local: p.goles_local,
        visitante: p.goles_visitante
      });
    }

    const firmasExistentes = new Set(
      [...grupos.values()].map(p => JSON.stringify(p))
    );

    for (const firma of firmas) {
      if (firmasExistentes.has(firma)) {
        throw new Error(
          "Una de estas quinielas ya fue registrada anteriormente."
        );
      }
    }

    const fechaEnvio = moment
      .tz("America/Mexico_City")
      .format("YYYY-MM-DD HH:mm:ss");

    const envios = [];
    const folios = [];


    // ==========================================
    // 🎁 PRECIO DEFINITIVO DE LA COMPRA
    // ==========================================

    const precioCompra = await calcularPrecioPromocional(
    quinielasNormalizadas.length,
    client
    );

    const compraId =
      Date.now().toString() +
      "_COMPRA_" +
      require("crypto").randomBytes(8).toString("hex");

    await client.query(`
      INSERT INTO compras_quinielas (
        compra_id,
        jornada,
        user_id,
        cantidad,
        precio_normal,
        precio_final,
        ahorro,
        promocion_id,
        promocion_nombre
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
    `, [
      compraId,
      jornadaNumero,
      userId,
      precioCompra.cantidad,
      precioCompra.precio_normal,
      precioCompra.precio_final,
      precioCompra.ahorro,
      precioCompra.promocion?.id ?? null,
      precioCompra.promocion?.nombre ?? null
    ]);


    for (const quiniela of quinielasNormalizadas) {
      const envioId =
        Date.now().toString() +
        "_MULTI_" +
        require("crypto").randomBytes(8).toString("hex");

      for (const p of quiniela) {
        await client.query(
          `INSERT INTO predicciones
           (user_id, partido_id, goles_local, goles_visitante,
            jornada, envio_id, telefono, estado_pago, fecha_envio)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            userId,
            p.partido_id,
            p.local,
            p.visitante,
            jornadaNumero,
            envioId,
            telefonoLimpio,
            "Pendiente",
            fechaEnvio
          ]
        );
      }

      envios.push(envioId);


      // 🎟️ Generar folio individual de cada quiniela
      const folio = await obtenerOCrearFolio(
        jornadaNumero,
        envioId,
        client
      );

      folios.push({
        envio_id: envioId,
        folio: folio
      });



      // Vincular esta quiniela con su compra
      await client.query(`
        INSERT INTO compras_quinielas_envios (
          compra_id,
          envio_id
        )
        VALUES ($1, $2)
      `, [
        compraId,
        envioId
      ]);

    }

   
    await client.query("COMMIT");

    return res.json({
      ok: true,
      compra_id: compraId,
      cantidad: envios.length,
      precio_normal: precioCompra.precio_normal,
      total: precioCompra.precio_final,
      ahorro: precioCompra.ahorro,
      promocion: precioCompra.promocion,
      envios,
      folios
    });



  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Error al revertir:", rollbackError);
      }
    }

    console.error("Error guardando múltiples:", error);

    return res.status(
      error.message.startsWith("duplicate key") ? 409 : 400
    ).json({
      ok: false,
      error: error.message || "No se pudieron guardar las quinielas."
    });

  } finally {
    if (client) client.release();
    enviosEnProceso.delete(llaveEnvio);
  }
});

// ==========================================================
// 🎁 CAPTURA ADMINISTRATIVA MÚLTIPLE


app.post("/admin/guardar-multiples", async (req, res) => {

  
const {
  password,
  nombre,
  telefono,
  jornada,
  quinielas,
  identificador_compra
} = req.body || {};



// 🔐 Validar el identificador único de compra
if (
  typeof identificador_compra !== "string" ||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(identificador_compra)
) {
  return res.status(400).json({
    ok: false,
    error: "Identificador de compra inválido."
  });
}

  // Validar contraseña administrativa
  if (
    !process.env.ADMIN_PASSWORD ||
    password !== process.env.ADMIN_PASSWORD
  ) {
    return res.status(403).json({
      ok: false,
      error: "Contraseña de administrador incorrecta."
    });
  }

  // Validar datos del participante
  if (
    typeof nombre !== "string" ||
    nombre.trim().length < 2 ||
    (telefono && !/^\d{10}$/.test(String(telefono)))
  ) {
    return res.status(400).json({
      ok: false,
      error: "Verifica el nombre y WhatsApp."
    });
  }

  // Validar jornada y cantidad de quinielas
  const jornadaNumero = Number(jornada);

  if (
    !Number.isInteger(jornadaNumero) ||
    jornadaNumero < 1 ||
    !Array.isArray(quinielas) ||
    quinielas.length < 1 ||
    quinielas.length > 100
  ) {
    return res.status(400).json({
      ok: false,
      error: "Jornada o cantidad de quinielas inválida."
    });
  }

  
  // ==========================================
  // ⚽ VALIDAR PARTIDOS Y HORARIO ADMINISTRATIVO
  // ==========================================

  try {

    
const resultado = await pool.query(`
  SELECT
    id,
    TO_CHAR(fecha, 'YYYY-MM-DD HH24:MI:SS') AS fecha
  FROM partidos
  WHERE jornada = $1
  ORDER BY partidos.fecha ASC, id ASC
`, [jornadaNumero]);

    const partidosJornada = resultado.rows;

    if (!partidosJornada.length) {
      return res.status(400).json({
        ok: false,
        error: "Esta jornada no tiene partidos registrados."
      });
    }

    // Cierre administrativo al inicio del primer partido
    const primerPartido = moment.tz(
      partidosJornada[0].fecha,
      "YYYY-MM-DD HH:mm:ss",
      "America/Mexico_City"
    );

    const ahora = moment.tz("America/Mexico_City");

    if (
      !primerPartido.isValid() ||
      ahora.isSameOrAfter(primerPartido)
    ) {
      return res.status(403).json({
        ok: false,
        error: "La captura administrativa está cerrada porque ya comenzó el primer partido."
      });
    }

    // IDs válidos de esta jornada
    const idsValidos = new Set(
      partidosJornada.map(p => Number(p.id))
    );

    // Revisar todas las quinielas
    for (const quiniela of quinielas) {

      if (
        !Array.isArray(quiniela) ||
        quiniela.length !== partidosJornada.length
      ) {
        return res.status(400).json({
          ok: false,
          error: "Cada quiniela debe contener todos los partidos de la jornada."
        });
      }

      const idsCapturados = new Set();

      for (const pronostico of quiniela) {

        const partidoId = pronostico?.partido_id;
        const gl = pronostico?.goles_local;
        const gv = pronostico?.goles_visitante;

        if (
          !Number.isSafeInteger(partidoId) ||
          !idsValidos.has(partidoId) ||
          idsCapturados.has(partidoId) ||
          !Number.isInteger(gl) ||
          !Number.isInteger(gv) ||
          gl < 0 || gl > 30 ||
          gv < 0 || gv > 30
        ) {
          return res.status(400).json({
            ok: false,
            error: "Una quiniela contiene partidos o marcadores inválidos."
          });
        }

        idsCapturados.add(partidoId);
      }
    }


    // ==========================================
    // 🔒 EVITAR QUINIELAS REPETIDAS EN ESTA COMPRA
    // ==========================================

    const combinaciones = new Set();

    for (const quiniela of quinielas) {

      const combinacion = [...quiniela]
        .sort((a, b) => a.partido_id - b.partido_id)
        .map(p =>
          `${p.partido_id}:${p.goles_local}-${p.goles_visitante}`
        )
        .join("|");

      if (combinaciones.has(combinacion)) {
        return res.status(400).json({
          ok: false,
          error: "Tienes dos quinielas idénticas. Cambia al menos un marcador."
        });
      }

      combinaciones.add(combinacion);
    }

    
    // ==========================================
    // 💾 GUARDAR QUINIELAS Y COMPRA
    // ==========================================

    const client = await pool.connect();
    let transaccionIniciada = false;

    try {
      await client.query("BEGIN");
      transaccionIniciada = true;


      // 🔐 Reservar identificador único de compra
      const compraReservada = await client.query(`
        INSERT INTO compras_admin_unicas (
          identificador_compra,
          jornada,
          estado
        )
        VALUES ($1, $2, 'procesando')
        ON CONFLICT (identificador_compra) DO NOTHING
        RETURNING identificador_compra
      `, [
        identificador_compra,
        jornadaNumero
      ]);

      // Evitar registrar nuevamente la misma compra
      if (compraReservada.rowCount === 0) {
        await client.query("ROLLBACK");
        transaccionIniciada = false;

        return res.status(409).json({
          ok: false,
          error: "Esta compra ya fue registrada. Verifica las quinielas antes de volver a intentar."
        });
      }


      // Bloquear los partidos durante la validación final.
      
const verificacion = await client.query(`
  SELECT
    id,
    TO_CHAR(fecha, 'YYYY-MM-DD HH24:MI:SS') AS fecha
  FROM partidos
  WHERE jornada = $1
  ORDER BY partidos.fecha ASC, id ASC
  FOR SHARE
`, [jornadaNumero]);


      if (
        verificacion.rows.length !== partidosJornada.length ||
        verificacion.rows.some(
          (p, i) =>
            Number(p.id) !== Number(partidosJornada[i].id)
        )
      ) {
        throw new Error(
          "Los partidos de la jornada cambiaron. Actualiza la página."
        );
      }

      const inicio = moment.tz(
        verificacion.rows[0].fecha,
        "YYYY-MM-DD HH:mm:ss",
        "America/Mexico_City"
      );

      if (
        !inicio.isValid() ||
        moment.tz("America/Mexico_City").isSameOrAfter(inicio)
      ) {
        throw new Error(
          "La captura administrativa ya está cerrada."
        );
      }

      // Buscar o crear al participante.
      const nombreLimpio = nombre.trim();
      const telefonoLimpio = String(telefono || "").trim();

      let usuario = await client.query(
        `SELECT id FROM users WHERE nombre = $1 LIMIT 1`,
        [nombreLimpio]
      );

      let userId;

      if (usuario.rows.length) {
        userId = usuario.rows[0].id;
      } else {
        usuario = await client.query(`
          INSERT INTO users (nombre, telefono)
          VALUES ($1, $2)
          RETURNING id
        `, [nombreLimpio, telefonoLimpio || null]);

        userId = usuario.rows[0].id;
      }

      // Calcular la promoción en el servidor.
      const precioCompra = await calcularPrecioPromocional(
        quinielas.length,
        client
      );

      const crypto = require("crypto");

      const compraId =
        Date.now().toString() +
        "_ADMIN_COMPRA_" +
        crypto.randomBytes(8).toString("hex");

      await client.query(`
        INSERT INTO compras_quinielas (
          compra_id,
          jornada,
          user_id,
          cantidad,
          precio_normal,
          precio_final,
          ahorro,
          promocion_id,
          promocion_nombre
        )
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      `, [
        compraId,
        jornadaNumero,
        userId,
        quinielas.length,
        precioCompra.precio_normal,
        precioCompra.precio_final,
        precioCompra.ahorro,
        precioCompra.promocion?.id ?? null,
        precioCompra.promocion?.nombre ?? null
      ]);

      const fechaEnvio = moment
        .tz("America/Mexico_City")
        .format("YYYY-MM-DD HH:mm:ss");

        const envios = [];
        const folios = [];


      for (const quiniela of quinielas) {

        const envioId =
          Date.now().toString() +
          "_ADMIN_MULTI_" +
          crypto.randomBytes(8).toString("hex");

        for (const p of quiniela) {

          await client.query(`
            INSERT INTO predicciones (
              user_id,
              partido_id,
              goles_local,
              goles_visitante,
              jornada,
              envio_id,
              telefono,
              estado_pago,
              fecha_envio
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
          `, [
            userId,
            p.partido_id,
            p.goles_local,
            p.goles_visitante,
            jornadaNumero,
            envioId,
            telefonoLimpio || null,
            "Pendiente",
            fechaEnvio
          ]);
        }

        await client.query(`
          INSERT INTO compras_quinielas_envios (
            compra_id,
            envio_id
          )
          VALUES ($1,$2)
        `, [compraId, envioId]);

        
        envios.push(envioId);

        // 🎟️ Generar folio de participación
        const folio = await obtenerOCrearFolio(
          jornadaNumero,
          envioId,
          client
        );

        folios.push({
          envio_id: envioId,
          folio: folio
        });
      }


      // Verificar nuevamente el horario antes de confirmar.
      if (
        moment.tz("America/Mexico_City").isSameOrAfter(inicio)
      ) {
        throw new Error(
          "Comenzó el primer partido antes de finalizar el registro."
        );
      }


      
      // 🔐 Confirmar la compra administrativa
      const compraConfirmada = await client.query(`
        UPDATE compras_admin_unicas
        SET
          estado = 'completado',
          cantidad = $2,
          total = $3,
          ahorro = $4
        WHERE identificador_compra = $1
          AND estado = 'procesando'
      `, [
        identificador_compra,
        envios.length,
        precioCompra.precio_final,
        precioCompra.ahorro
      ]);

      // 🔒 Verificar que se actualizó exactamente una compra
      if (compraConfirmada.rowCount !== 1) {
        throw new Error(
          "No se pudo confirmar la compra administrativa."
        );
      }

      
      
      await client.query("COMMIT");
      transaccionIniciada = false;

      return res.json({
        ok: true,
        compra_id: compraId,
        cantidad: envios.length,
        precio_normal: precioCompra.precio_normal,
        total: precioCompra.precio_final,
        ahorro: precioCompra.ahorro,
        promocion: precioCompra.promocion,
        envios,
        folios
      });


    } catch (error) {

      if (transaccionIniciada) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error(
            "Error al revertir la compra:",
            rollbackError
          );
        }
      }

      console.error(
        "Error guardando captura administrativa múltiple:",
        error
      );

      return res.status(400).json({
        ok: false,
        error: error.message ||
          "No se pudieron registrar las quinielas."
      });

    } finally {
      client.release();
    }


  } catch (error) {

    console.error("Error validando captura múltiple:", error);

    return res.status(500).json({
      ok: false,
      error: "No se pudieron validar las quinielas."
    });

  }


});

// Registro de varias quinielas con promociones
// Cierre: inicio del primer partido
// ==========================================================

// Aquí se incorporará la ruta:
// POST /admin/guardar-multiples
//
// Reutilizará calcularPrecioPromocional()
// y guardará todas las quinielas en una transacción.

// ==========================================================
// 🔓 CAPTURA ADMINISTRATIVA DE QUINIELAS
// Permite registrar después del cierre público
// pero SOLO hasta que comience el primer partido.
// ==========================================================

app.post('/admin/guardar-quiniela', async (req, res) => {

  const {
    password,
    nombre,
    telefono,
    jornada,
    pronosticos
  } = req.body;

  try {

    // 🔐 VALIDAR CONTRASEÑA ADMIN
    if (password !== process.env.ADMIN_PASSWORD) {

      return res.status(403).json({
        ok: false,
        error: "Contraseña de administrador incorrecta."
      });

    }

    // 👤 VALIDAR NOMBRE
    if (!nombre || nombre.trim().length < 2) {

      return res.status(400).json({
        ok: false,
        error: "Escribe un nombre válido."
      });

    }

    // 📅 VALIDAR JORNADA
    if (!jornada) {

      return res.status(400).json({
        ok: false,
        error: "Jornada requerida."
      });

    }

    // 📝 VALIDAR PRONÓSTICOS
    if (!Array.isArray(pronosticos) || pronosticos.length === 0) {

      return res.status(400).json({
        ok: false,
        error: "No hay pronósticos para guardar."
      });

    }

    // ⚽ OBTENER PARTIDOS DE LA JORNADA
    const partidosResult = await pool.query(`
      SELECT
        id,
        fecha
      FROM partidos
      WHERE jornada = $1
      ORDER BY fecha ASC
    `, [jornada]);

    if (partidosResult.rows.length === 0) {

      return res.status(400).json({
        ok: false,
        error: "La jornada no tiene partidos."
      });

    }

    // ⏰ PRIMER PARTIDO
    const primerPartido = moment.tz(
      partidosResult.rows[0].fecha,
      "YYYY-MM-DD HH:mm:ss",
      "America/Mexico_City"
    );

    const ahora = moment.tz(
      "America/Mexico_City"
    );

    // 🔒 CERRAR EXACTAMENTE CUANDO COMIENZA
    if (ahora.isSameOrAfter(primerPartido)) {

      return res.status(403).json({

        ok: false,

        error:
          "Ya comenzó el primer partido. " +
          "La captura administrativa está cerrada.",

        fechaPrimerPartido:
          primerPartido.format("YYYY-MM-DD HH:mm:ss")

      });

    }

    // ✅ IDS DE PARTIDOS VÁLIDOS
    const idsValidos = new Set(
      partidosResult.rows.map(
        p => Number(p.id)
      )
    );

    // ✅ DEBE HABER UN PRONÓSTICO POR PARTIDO
    if (pronosticos.length !== partidosResult.rows.length) {

      return res.status(400).json({

        ok: false,

        error:
          "Debes capturar el marcador de todos los partidos."

      });

    }

    // 🔍 VALIDAR CADA PRONÓSTICO
    const idsUsados = new Set();

    for (const p of pronosticos) {

      const partidoId =
        Number(p.partido_id);

      if (!idsValidos.has(partidoId)) {

        return res.status(400).json({

          ok: false,

          error:
            "Uno de los partidos no pertenece a esta jornada."

        });

      }

      if (idsUsados.has(partidoId)) {

        return res.status(400).json({

          ok: false,

          error:
            "Hay un partido repetido en los pronósticos."

        });

      }

      idsUsados.add(partidoId);

      if (
        p.goles_local === "" ||
        p.goles_visitante === "" ||
        p.goles_local == null ||
        p.goles_visitante == null
      ) {

        return res.status(400).json({

          ok: false,

          error:
            "Debes capturar todos los marcadores."

        });

      }

      if (
        !Number.isInteger(
          Number(p.goles_local)
        ) ||
        !Number.isInteger(
          Number(p.goles_visitante)
        )
      ) {

        return res.status(400).json({

          ok: false,

          error:
            "Los marcadores deben ser números."

        });

      }

    }

    const nombreLimpio =
      nombre.trim();

    const telefonoLimpio =
      telefono
        ? telefono.trim()
        : null;

    // 👤 BUSCAR O CREAR USUARIO
    let user =
      await pool.query(
        `
        SELECT id
        FROM users
        WHERE nombre = $1
        LIMIT 1
        `,
        [nombreLimpio]
      );

    let userId;

    if (user.rows.length === 0) {

      const nuevoUsuario =
        await pool.query(
          `
          INSERT INTO users
          (
            nombre,
            telefono
          )
          VALUES
          ($1,$2)
          RETURNING id
          `,
          [
            nombreLimpio,
            telefonoLimpio
          ]
        );

      userId =
        nuevoUsuario.rows[0].id;

    } else {

      userId =
        user.rows[0].id;

    }

    // 🆔 ID ÚNICO DE LA QUINIELA
    const envioId =
      Date.now().toString() +
      "_ADMIN_" +
      Math.random()
        .toString(36)
        .substring(2, 8);

    // 📅 FECHA DE REGISTRO
    const fechaEnvio =
      moment
        .tz("America/Mexico_City")
        .format("YYYY-MM-DD HH:mm:ss");

    // 🔥 TRANSACCIÓN
    const client =
      await pool.connect();

    try {

      await client.query("BEGIN");

      for (const p of pronosticos) {

        const golesLocal =
          parseInt(
            p.goles_local,
            10
          );

        const golesVisitante =
          parseInt(
            p.goles_visitante,
            10
          );

        await client.query(
          `
          INSERT INTO predicciones
          (
            user_id,
            partido_id,
            goles_local,
            goles_visitante,
            jornada,
            envio_id,
            telefono,
            estado_pago,
            fecha_envio
          )
          VALUES
          ($1,$2,$3,$4,$5,$6,$7,$8,$9)
          `,
          [
            userId,
            Number(p.partido_id),
            golesLocal,
            golesVisitante,
            jornada,
            envioId,
            telefonoLimpio,
            "Pendiente",
            fechaEnvio
          ]
        );

      }

      
      // 🎟️ Generar folio único de participación
      const folio = await obtenerOCrearFolio(
        jornada,
        envioId,
        client
      );

      await client.query("COMMIT");

      return res.json({

        ok: true,

        envio_id: envioId,

        folio: folio,

        fechaEnvio,

        fechaPrimerPartido:
          primerPartido.format(
            "YYYY-MM-DD HH:mm:ss"
          )

      });

    } catch (error) {

      await client.query("ROLLBACK");

      throw error;

    } finally {

      client.release();

    }

  } catch (err) {

    console.error(
      "❌ ERROR CAPTURA ADMIN:",
      err
    );

    return res.status(500).json({

      ok: false,

      error:
        "Error interno al registrar la quiniela."

    });

  }

});

app.post('/admin/resultado', verificarAdmin, async (req, res) => {
try {
    const { partido_id, goles_local, goles_visitante } = req.body;

    await pool.query(
      `UPDATE partidos 
       SET goles_local = $1, goles_visitante = $2
       WHERE id = $3`,
      [goles_local, goles_visitante, partido_id]
    );

    res.json({ ok: true });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al guardar resultado' });
  }
});

// ==========================================
// RESTABLECER RESULTADO OFICIAL
// ==========================================

app.post('/admin/resultado/restablecer', verificarAdmin, async (req, res) => {

    const id = Number(req.body?.partido_id);

    if (
        !Number.isInteger(id) ||
        id <= 0 ||
        id > 2147483647
    ) {
        return res.status(400).json({
            ok: false,
            error: "Partido inválido."
        });
    }

    let client;

    try {

        client = await pool.connect();

        await client.query("BEGIN");

        const consulta = await client.query(`
            SELECT jornada, goles_local, goles_visitante
            FROM partidos
            WHERE id = $1
            FOR UPDATE
        `, [id]);

        if (!consulta.rows.length) {

            await client.query("ROLLBACK");

            return res.status(404).json({
                ok: false,
                error: "Partido no encontrado."
            });

        }

        const partido = consulta.rows[0];

        let campeonesRetirados = 0;

        if (
            partido.goles_local != null ||
            partido.goles_visitante != null
        ) {

            await client.query(`
                UPDATE partidos
                SET
                    goles_local = NULL,
                    goles_visitante = NULL
                WHERE id = $1
            `, [id]);

            const resultado = await client.query(`
                DELETE FROM campeones
                WHERE jornada = $1
            `, [partido.jornada]);

            campeonesRetirados = resultado.rowCount;

        }

        await client.query("COMMIT");

        return res.json({
            ok: true,
            campeonesRetirados
        });

    } catch (error) {

        if (client) {
            await client.query("ROLLBACK").catch(() => {});
        }

        console.error(error);

        return res.status(500).json({
            ok: false,
            error: "No se pudo restablecer el marcador."
        });

    } finally {

        if (client) client.release();

    }

});


function normalizarTelefonoRecordatorioSQL(columna) {
    const d = `regexp_replace(COALESCE(${columna}, ''), '[^0-9]', '', 'g')`;

    return `(CASE
        WHEN ${d} ~ '^[0-9]{10}$' THEN ${d}
        WHEN ${d} ~ '^52[0-9]{10}$' THEN RIGHT(${d}, 10)
        WHEN ${d} ~ '^521[0-9]{10}$' THEN RIGHT(${d}, 10)
        ELSE NULL
    END)`;
}

function consultaRecordatoriosSQL() {
    return `
        WITH contactos AS (
            SELECT
                u.id,
                u.nombre,
                u.telefono,
                u.recordatorio_enviado,
                u.fecha_recordatorio,
                u.ocultar_recordatorio,
                ${normalizarTelefonoRecordatorioSQL('u.telefono')}
                    AS numero
            FROM users u
        ),

        estado_numero AS (
            SELECT
                numero,
                BOOL_OR(
                    COALESCE(recordatorio_enviado, FALSE)
                ) AS recordatorio_enviado,
                MAX(fecha_recordatorio) AS fecha_recordatorio
            FROM contactos
            WHERE numero IS NOT NULL
            GROUP BY numero
        ),

        registrados AS (
            SELECT DISTINCT
                p.user_id,
                ${normalizarTelefonoRecordatorioSQL('p.telefono')}
                    AS numero_envio,
                c.numero AS numero_usuario
            FROM predicciones p
            LEFT JOIN contactos c
                ON c.id = p.user_id
            WHERE p.jornada = $1
        ),

        elegibles AS (
            SELECT
                c.id,
                c.nombre,
                c.numero AS telefono,
                e.recordatorio_enviado,
                e.fecha_recordatorio
            FROM contactos c
            JOIN estado_numero e
                ON e.numero = c.numero

            WHERE COALESCE(
                c.ocultar_recordatorio, FALSE
            ) = FALSE

            AND NOT EXISTS (
                SELECT 1
                FROM registrados r
                WHERE r.user_id = c.id
                   OR r.numero_envio = c.numero
                   OR r.numero_usuario = c.numero
            )
        )
    `;
}


app.post('/recordatorio/enviado', verificarAdmin, async (req, res) => {

    const id = Number(req.body?.id);
    const jornada = Number(req.body?.jornada);

    if (
        !Number.isInteger(id) ||
        id <= 0 ||
        id > 2147483647 ||
        !Number.isInteger(jornada) ||
        jornada <= 0 ||
        jornada > 2147483647
    ) {
        return res.status(400).json({
            error: 'Datos inválidos.'
        });
    }

    let client;

    try {

        client = await pool.connect();

        await client.query('BEGIN');

        await client.query(
            'SELECT pg_advisory_xact_lock(72601, $1::INTEGER)',
            [jornada]
        );

        const actual = await client.query(`
            SELECT MAX(jornada) AS jornada
            FROM partidos
        `);

        const estado =
            await obtenerEstadoCierreJornada(jornada, client);

        if (
            Number(actual.rows[0].jornada) !== jornada ||
            !estado.tiene_partidos ||
            estado.bloqueada
        ) {

            await client.query('ROLLBACK');

            return res.status(409).json({
                error: 'La jornada no está disponible para enviar recordatorios.'
            });
        }

        const resultado = await client.query(

            consultaRecordatoriosSQL() + `
                SELECT *
                FROM elegibles
                WHERE id = $2
            `,

            [jornada, id]
        );

        const usuario = resultado.rows[0];

        if (!usuario || usuario.recordatorio_enviado) {

            await client.query('ROLLBACK');

            return res.status(409).json({
                error: 'Este número ya registró su quiniela, ya fue avisado o ya no está disponible.'
            });
        }

        // Marcar todos los registros del mismo teléfono.

        await client.query(`
            UPDATE users
            SET
                recordatorio_enviado = TRUE,
                fecha_recordatorio = NOW()

            WHERE ${normalizarTelefonoRecordatorioSQL('telefono')} = $1
        `, [usuario.telefono]);

        await client.query('COMMIT');

        return res.json({
            ok: true,
            nombre: usuario.nombre,
            telefono: usuario.telefono,
            limite: estado.limite
        });

    } catch (error) {

        if (client) {
            await client.query('ROLLBACK').catch(() => {});
        }

        console.error('Error en recordatorio:', error);

        return res.status(500).json({
            error: 'No se pudo preparar el recordatorio.'
        });

    } finally {

        if (client) client.release();

    }
});


app.post('/recordatorios/quitar', verificarAdmin, async (req, res) => {
    const { ids } = req.body;

    try{

        await pool.query(

            `
            UPDATE users
            SET ocultar_recordatorio = TRUE
            WHERE id = ANY($1)
            `,

            [ids]

        );

        res.json({ ok:true });

    }catch(err){

        console.error(err);

        res.status(500).json({
            error:"No fue posible quitar los participantes."
        });

    }

});

app.post('/recordatorios/eliminar', verificarAdmin, async (req, res) => {
    const { ids } = req.body;

    try{

        await pool.query(

            `
            DELETE FROM users
            WHERE id = ANY($1)
            `,

            [ids]

        );

        res.json({ ok:true });

    }catch(err){

        console.error(err);

        res.status(500).json({
            error:"No fue posible eliminar los participantes."
        });

    }

});

app.delete('/admin/partido/:id', async (req, res) => {

  try {

    const id = req.params.id;

    await pool.query(
      `DELETE FROM partidos WHERE id = $1`,
      [id]
    );

    res.json({ ok: true });

  } catch (err) {

    console.error(err);

    res.status(500).json({
      error: 'Error eliminando partido'
    });

  }

});

app.put('/admin/partido/:id', async (req, res) => {

  try {

    const { id } = req.params;

    const {
      local,
      visitante,
      fecha,
      jornada,
      liga,
      logo_local,
      logo_visitante
    } = req.body;

    const fechaMexico = moment
  .tz(fecha, "YYYY-MM-DDTHH:mm", "America/Mexico_City")
  .format("YYYY-MM-DD HH:mm:ss");

    await pool.query(`
      UPDATE partidos
      SET
        local = $1,
        visitante = $2,
        fecha = $3,
        jornada = $4,
        liga = $5,
        logo_local = $6,
        logo_visitante = $7
      WHERE id = $8
    `, [
      local,
      visitante,
      fechaMexico,
      jornada,
      liga,
      logo_local,
      logo_visitante,
      id
    ]);

    res.json({ ok: true });

  } catch (err) {

    console.error(err);

    res.status(500).json({
      error: 'Error actualizando partido'
    });

  }

});



// 🔥 TABLA
function calcularPuntos(p, pr) {
  if (p.goles_local === pr.goles_local && p.goles_visitante === pr.goles_visitante) return 2;

  if (
    (p.goles_local > p.goles_visitante && pr.goles_local > pr.goles_visitante) ||
    (p.goles_local < p.goles_visitante && pr.goles_local < pr.goles_visitante) ||
    (p.goles_local === p.goles_visitante && pr.goles_local === pr.goles_visitante)
  ) return 1;

  return 0;
}


async function limpiarSemanaCiclo(jornada) {

  const MAX_SEMANAS = 20;

  if (jornada <= MAX_SEMANAS) return;

  const semanaEliminar = jornada - MAX_SEMANAS;

  console.log("🧹 Eliminando semana:", semanaEliminar);

  await pool.query(
    `DELETE FROM predicciones WHERE jornada = $1`,
    [semanaEliminar]
  );

  await pool.query(
    `DELETE FROM partidos WHERE jornada = $1`,
    [semanaEliminar]
  );

  // ❗ NO borres campeones (historial)
}


async function fetchTabla(jornada, db = pool) {
  const result = await db.query(`
    SELECT pr.envio_id, u.nombre,
           p.goles_local, p.goles_visitante,
           pr.goles_local AS pr_local,
           pr.goles_visitante AS pr_visitante
    FROM predicciones pr
    JOIN partidos p ON pr.partido_id = p.id
    JOIN users u ON pr.user_id = u.id
    WHERE pr.jornada = $1
    ORDER BY pr.envio_id, pr.partido_id`, 
    [jornada]);

  const tabla = {};

  result.rows.forEach(row => {
    if (!tabla[row.envio_id]) {
      tabla[row.envio_id] = {
        nombre: row.nombre,
        puntos: 0,
        detalles: [],
        picks: []
      };
    }

    // ⚪ SIN RESULTADO
    if (row.goles_local == null || row.goles_visitante == null) {
      tabla[row.envio_id].detalles.push("gris");
      tabla[row.envio_id].picks.push(`${row.pr_local}-${row.pr_visitante}`);
      return;
    }

    // 🟢 2 pts
    if (row.goles_local === row.pr_local && row.goles_visitante === row.pr_visitante) {
      tabla[row.envio_id].puntos += 2;
      tabla[row.envio_id].detalles.push("verde");
    tabla[row.envio_id].picks.push(`${row.pr_local}-${row.pr_visitante}`);
    }

    // 🟡 1 pt
    else if (
      (row.goles_local > row.goles_visitante && row.pr_local > row.pr_visitante) ||
      (row.goles_local < row.goles_visitante && row.pr_local < row.pr_visitante) ||
      (row.goles_local === row.goles_visitante && row.pr_local === row.pr_visitante)
    ) {
      tabla[row.envio_id].puntos += 1;
      tabla[row.envio_id].detalles.push("amarillo");
      tabla[row.envio_id].picks.push(`${row.pr_local}-${row.pr_visitante}`);
    }

    // 🔴 0 pts
    else {
      tabla[row.envio_id].detalles.push("rojo");
      tabla[row.envio_id].picks.push(`${row.pr_local}-${row.pr_visitante}`);
    }
  });

return Object.values(tabla)
  .sort((a, b) => b.puntos - a.puntos);
}


app.get("/tabla-imagen", verificarAdmin, async (req, res) => {

    res.set("Cache-Control", "no-store");

    const jornada = req.query.jornada || 1;

    try {

        const partidosResult = await pool.query(`
            SELECT *
            FROM partidos
            WHERE jornada = $1
            ORDER BY COALESCE(orden,999), id
        `,[jornada]);

        const partidos = partidosResult.rows;

        const tabla = await fetchTabla(jornada);

        const bolsaResult = await pool.query(`
            SELECT COUNT(DISTINCT envio_id) participantes
            FROM predicciones
            WHERE jornada = $1
        `,[jornada]);

        const participantes =
            parseInt(bolsaResult.rows[0].participantes || 0);

        
        // 💰 Calcular la recaudación real de todas las compras
        // Incluye pagadas y pendientes, con descuentos.

        const ingresosResult = await pool.query(`
            SELECT COALESCE(SUM(precio_final), 0) AS total
            FROM compras_quinielas
            WHERE jornada = $1
        `, [jornada]);

        // Quinielas antiguas o administrativas sin compra vinculada
        const anterioresResult = await pool.query(`
            SELECT COUNT(DISTINCT pr.envio_id) AS total
            FROM predicciones pr
            LEFT JOIN compras_quinielas_envios ce
                ON ce.envio_id = pr.envio_id
            WHERE pr.jornada = $1
              AND ce.envio_id IS NULL
        `, [jornada]);

        const totalCompras =
            Number(ingresosResult.rows[0].total) || 0;

        const totalAnteriores =
            Number(anterioresResult.rows[0].total) || 0;

        const recaudado = Math.round(
            (totalCompras + totalAnteriores * 50) * 100
        ) / 100;


        // 💰 Bolsa de premios con promociones
        const {
            bolsaPremios
        } = await calcularBolsaPremios(jornada);

        const bolsa = bolsaPremios;


        const premio =
            participantes <= 750
                ? bolsa
                : bolsa * 0.65;

        res.json({

            jornada,

            premio,

            participantes,

            partidos,

            tabla

        });

    }

    catch(err){

        console.error(err);

        res.status(500).json({
            error:true
        });

    }

});

// ==========================================
// 🔒 TABLA PÚBLICA DE RESULTADOS
// ==========================================

app.get('/tabla', async (req, res) => {

    res.set("Cache-Control", "no-store");

    try {

        const jornada = Number(req.query.jornada);

        if (
            !Number.isInteger(jornada) ||
            jornada <= 0 ||
            jornada > 2147483647
        ) {

            return res.status(400).json({
                error: "Jornada inválida."
            });

        }

        const estado =
            await obtenerEstadoCierreJornada(jornada);

        const esAdmin =
            req.session?.esAdmin === true;

        // Ocultar pronósticos mientras esté abierta

        if (!estado.bloqueada && !esAdmin) {

            return res.json([]);

        }

        const tabla = await fetchTabla(jornada);

        return res.json(tabla);

    } catch (error) {

        console.error(
            "❌ Error consultando tabla:",
            error
        );

        return res.status(500).json({
            error: "No se pudo consultar la tabla."
        });

    }

});


app.get('/admin/participantes', async (req, res) => {

  try {

    const { jornada } = req.query;

    const result = await pool.query(`
  SELECT DISTINCT ON (pr.envio_id)
     u.nombre,
     pr.telefono,
     TO_CHAR(pr.fecha_envio, 'DD/MM/YYYY HH24:MI:SS') AS fecha_envio,
     pr.envio_id
  FROM predicciones pr
  JOIN users u
    ON pr.user_id = u.id
  WHERE pr.jornada = $1
  ORDER BY pr.envio_id, pr.fecha_envio DESC
    `, [jornada]);

    res.json(result.rows);

  } catch (err) {

    console.error(err);

    res.status(500).json({
      error: "Error participantes"
    });

  }

});

// 📝 Jugadores con quiniela de una jornada
app.get('/admin/jugadores', async (req, res) => {

    try{

        const { jornada } = req.query;

        const result = await pool.query(`

            SELECT

                u.id,

                u.nombre,

                p.envio_id,

                MIN(p.fecha_envio) AS fecha_envio

            FROM predicciones p

            INNER JOIN users u
                ON u.id = p.user_id

            WHERE p.jornada = $1

            GROUP BY
                u.id,
                u.nombre,
                p.envio_id

            ORDER BY
                u.nombre,
                MIN(p.fecha_envio)

        `,[jornada]);

        res.json(result.rows);

    }catch(err){

        console.error(err);

        res.status(500).json({
            error:err.message
        });

    }

});



// 📝 Obtener pronósticos de un jugador
app.get('/admin/pronosticos', async (req, res) => {

  try {

    const { jornada, envio_id } = req.query;

    const result = await pool.query(`
      SELECT
        p.id AS partido_id,
        p.local,
        p.visitante,
        pr.goles_local,
        pr.goles_visitante
      FROM predicciones pr
      INNER JOIN partidos p
        ON pr.partido_id = p.id
      WHERE
        pr.envio_id = $1
        AND pr.jornada = $2
      ORDER BY p.orden
    `, [envio_id, jornada]);

    res.json(result.rows);

  } catch (err) {

    console.error(err);

    res.status(500).json({
      error: err.message
    });

  }

});

// 📝 Guardar cambios de pronósticos
app.post('/admin/editar-pronosticos', async (req, res) => {
  console.log("🚀 ENTRÓ A EDITAR PRONÓSTICOS");
  console.log(req.body);

    const { envio_id, jornada, pronosticos } = req.body;

    const client = await pool.connect();

try{

    const primerPartido = await client.query(`
    SELECT fecha::text AS fecha
    FROM partidos
    WHERE jornada = $1
    ORDER BY fecha ASC
    LIMIT 1
`, [jornada]);

if (primerPartido.rows.length > 0) {

  console.log(primerPartido.rows[0].fecha);
console.log(typeof primerPartido.rows[0].fecha);
console.log(primerPartido.rows[0].fecha instanceof Date);

const fechaBD = moment.tz(
    primerPartido.rows[0].fecha,
    "YYYY-MM-DD HH:mm:ss",
    "America/Mexico_City"
);

const ahora = moment.tz("America/Mexico_City");

console.log("Fecha México:", fechaBD.format());
console.log("Ahora México:", ahora.format());

if (ahora.isSameOrAfter(fechaBD)) {

    return res.status(403).json({
        ok:false,
        error:"La jornada ya inició."
    });

}
}

        await client.query('BEGIN');

        for(const p of pronosticos){
          console.log(p);

            await client.query(`
                UPDATE predicciones
                SET
                  goles_local = $1,
                  goles_visitante = $2
                WHERE
                  envio_id = $3
                  AND partido_id = $4
            `,[
                p.goles_local,
                p.goles_visitante,
                envio_id,
                p.partido_id
            ]);

        }

        await client.query('COMMIT');

        res.json({
            ok:true
        });

    }catch(err){

        await client.query('ROLLBACK');

        console.error(err);

        res.status(500).json({
            ok:false,
            error:err.message
        });

    }finally{

        client.release();

    }

});

app.post("/admin/cambiar-nombre", async (req, res) => {

    const { envio_id, nombre } = req.body;

    if (!envio_id || !nombre || !nombre.trim()) {
        return res.status(400).json({
            ok: false,
            error: "envio_id y nombre son requeridos."
        });
    }

    const client = await pool.connect();

    try {

        await client.query("BEGIN");

        // Obtener el usuario y teléfono actuales de ESTA quiniela
        const usuarioActual = await client.query(`
            SELECT
                pr.user_id,
                u.telefono
            FROM predicciones pr
            INNER JOIN users u
                ON u.id = pr.user_id
            WHERE pr.envio_id = $1
            LIMIT 1
        `, [envio_id]);

        if (usuarioActual.rows.length === 0) {
            throw new Error("Quiniela no encontrada.");
        }

        const telefonoActual = usuarioActual.rows[0].telefono;

        // Buscar si el nombre ya existe
const usuarioExistente = await client.query(`
    SELECT id
    FROM users
    WHERE nombre = $1
    LIMIT 1
`, [nombre.trim()]);

let nuevoUserId;

if (usuarioExistente.rows.length > 0) {

    // El nombre ya existe → reutilizamos ese usuario
    nuevoUserId = usuarioExistente.rows[0].id;

} else {

    // El nombre no existe → creamos uno nuevo
    const nuevoUsuario = await client.query(`
        INSERT INTO users (
            nombre,
            telefono
        )
        VALUES ($1, $2)
        RETURNING id
    `, [
        nombre.trim(),
        telefonoActual
    ]);

    nuevoUserId = nuevoUsuario.rows[0].id;
}

        // Cambiar solamente ESTA quiniela
        await client.query(`
            UPDATE predicciones
            SET user_id = $1
            WHERE envio_id = $2
        `, [
            nuevoUserId,
            envio_id
        ]);

        await client.query("COMMIT");

        res.json({
            ok: true,
            user_id: nuevoUserId
        });

    } catch (err) {

        await client.query("ROLLBACK");

        console.error("❌ ERROR CAMBIANDO NOMBRE:", err);

        res.status(500).json({
            ok: false,
            error: "No fue posible actualizar el nombre."
        });

    } finally {

        client.release();

    }

});


// ==========================================
// 🗑️ ELIMINAR QUINIELA O COMPRA PROMOCIONAL
// ==========================================

app.post("/admin/eliminar-quiniela", verificarAdmin, async (req, res) => {

    // 🔒 Verificar origen de la solicitud
    const origen = req.get("Origin");

    if (origen !== `${req.protocol}://${req.get("host")}`) {
        return res.status(403).json({
            ok: false,
            error: "Origen no autorizado."
        });
    }

    const { envio_id, jornada } = req.body || {};

    const jornadaNumero = Number(jornada);

    if (
        typeof envio_id !== "string" ||
        !envio_id.trim() ||
        !Number.isSafeInteger(jornadaNumero) ||
        jornadaNumero <= 0
    ) {
        return res.status(400).json({
            ok: false,
            error: "Datos de la quiniela no válidos."
        });
    }

    let client;

    try {

        client = await pool.connect();

        await client.query("BEGIN");

        // Evitar modificaciones simultáneas durante la eliminación
        await client.query(`
            LOCK TABLE compras_quinielas,
                       compras_quinielas_envios,
                       predicciones
            IN SHARE ROW EXCLUSIVE MODE
        `);

        // 1️⃣ Buscar la quiniela seleccionada
        const resultado = await client.query(`
            SELECT envio_id, jornada, user_id, estado_pago
            FROM predicciones
            WHERE envio_id = $1
              AND jornada = $2
        `, [envio_id, jornadaNumero]);

        if (!resultado.rows.length) {

            await client.query("ROLLBACK");

            return res.status(404).json({
                ok: false,
                error: "La quiniela no existe o ya fue eliminada."
            });

        }

        // 2️⃣ Buscar la compra original
        const compraResultado = await client.query(`
            SELECT c.*
            FROM compras_quinielas c
            INNER JOIN compras_quinielas_envios ce
                ON ce.compra_id = c.compra_id
            WHERE ce.envio_id = $1
              AND c.jornada = $2
            FOR UPDATE OF c
        `, [envio_id, jornadaNumero]);

        const compra = compraResultado.rows[0];

        let enviosEliminar = [envio_id];

        let esPromocion = false;

        if (compra) {

            // Detectar promoción original, aunque ya no esté activa
            esPromocion = Number(compra.ahorro) > 0;

            // Obtener todas las quinielas de la compra
            const vinculadas = await client.query(`
                SELECT envio_id
                FROM compras_quinielas_envios
                WHERE compra_id = $1
            `, [compra.compra_id]);

            const enviosCompra = vinculadas.rows.map(
                fila => fila.envio_id
            );

            // Verificar integridad de la compra
            const existentes = await client.query(`
                SELECT DISTINCT envio_id
                FROM predicciones
                WHERE envio_id = ANY($1::text[])
                  AND jornada = $2
            `, [enviosCompra, jornadaNumero]);

            if (
                enviosCompra.length !== Number(compra.cantidad) ||
                existentes.rows.length !== enviosCompra.length
            ) {
                throw new Error(
                    "La compra presenta inconsistencias. No se eliminó ningún registro."
                );
            }

            // Si es promoción, eliminar la compra completa
            if (esPromocion) {

                enviosEliminar = enviosCompra;

            }

        }

        // 3️⃣ Eliminar únicamente las predicciones correspondientes
        await client.query(`
            DELETE FROM predicciones
            WHERE envio_id = ANY($1::text[])
              AND jornada = $2
        `, [enviosEliminar, jornadaNumero]);

        // 4️⃣ Actualizar o eliminar la compra
        if (compra) {

            if (
                esPromocion ||
                Number(compra.cantidad) === 1
            ) {

                // Eliminar compra completa.
                // Sus vínculos se eliminan mediante ON DELETE CASCADE.
                await client.query(`
                    DELETE FROM compras_quinielas
                    WHERE compra_id = $1
                      AND jornada = $2
                `, [compra.compra_id, jornadaNumero]);

            } else {

                // Eliminar únicamente el vínculo seleccionado
                await client.query(`
                    DELETE FROM compras_quinielas_envios
                    WHERE compra_id = $1
                      AND envio_id = $2
                `, [compra.compra_id, envio_id]);

                // Recalcular importe de la compra normal
                await client.query(`
                    UPDATE compras_quinielas
                    SET cantidad = cantidad - 1,
                        precio_normal = precio_normal - $2,
                        precio_final = precio_final - $2
                    WHERE compra_id = $1
                      AND jornada = $3
                `, [
                    compra.compra_id,
                    PRECIO_BASE_QUINIELA,
                    jornadaNumero
                ]);

            }

        }

        // 5️⃣ Confirmar todos los cambios
        await client.query("COMMIT");

        console.log("🗑️ Quinielas eliminadas:", {
            jornada: jornadaNumero,
            promocion: esPromocion,
            cantidad: enviosEliminar.length,
            envios: enviosEliminar
        });

        return res.json({
            ok: true,
            es_promocion: esPromocion,
            eliminadas: enviosEliminar.length,
            mensaje: esPromocion
                ? "Compra promocional eliminada correctamente."
                : "Quiniela eliminada correctamente."
        });

    } catch (error) {

        if (client) {

            try {
                await client.query("ROLLBACK");
            } catch (rollbackError) {
                console.error(rollbackError);
            }

        }

        console.error("Error eliminando quiniela:", error);

        return res.status(500).json({
            ok: false,
            error: "No se pudo eliminar la quiniela. Verifica la integridad de la compra."
        });

    } finally {

        if (client) client.release();

    }

});


// =========================================
// ESTADO DE QUINIELAS
// =========================================

app.get("/admin/estado-quinielas", async (req, res) => {
    try {

        const jornada = parseInt(req.query.jornada);

        if (!jornada) {
            return res.status(400).json({
                ok: false,
                error: "Jornada requerida"
            });
        }

        
const resultado = await pool.query(`
    SELECT
        pr.envio_id,
        u.nombre,
        pr.telefono,
        MIN(pr.fecha_envio) AS fecha_envio,
        MIN(pr.estado_pago) AS estado_pago,

        
        
MAX(c.compra_id) AS compra_id,
MAX(c.cantidad) AS cantidad_compra,
MAX(c.precio_normal) AS precio_normal_compra,
MAX(c.precio_final) AS precio_final_compra,
MAX(c.ahorro) AS ahorro_compra,
MAX(c.promocion_id) AS promocion_id,
MAX(c.promocion_nombre) AS promocion_nombre,
COALESCE(MAX(c.ahorro), 0) > 0 AS es_promocion


    FROM predicciones pr

    JOIN users u
        ON u.id = pr.user_id

    LEFT JOIN compras_quinielas_envios ce
        ON ce.envio_id = pr.envio_id

    LEFT JOIN compras_quinielas c
        ON c.compra_id = ce.compra_id


    WHERE pr.jornada = $1

    GROUP BY
        pr.envio_id,
        u.nombre,
        pr.telefono

    ORDER BY fecha_envio DESC
`, [jornada]);


        res.json({
            ok: true,
            quinielas: resultado.rows
        });

    } catch (err) {

        console.error(err);

        res.status(500).json({
            ok: false,
            error: "Error al obtener quinielas"
        });

    }
});

app.get('/admin/estado-edicion', async (req, res) => {

    try{

        const { jornada } = req.query;

        const result = await pool.query(`
            SELECT
                TO_CHAR(fecha, 'YYYY-MM-DD HH24:MI:SS') AS fecha
            FROM partidos
            WHERE jornada = $1
            ORDER BY fecha ASC
            LIMIT 1
        `,[jornada]);

        if(result.rows.length === 0){

            return res.json({
                abierta:true
            });

        }

        const primerPartido = moment.tz(
            result.rows[0].fecha,
            "YYYY-MM-DD HH:mm:ss",
            "America/Mexico_City"
        );

        const ahora = moment.tz("America/Mexico_City");

        console.log("BD:", result.rows[0].fecha);
        console.log("Inicio:", primerPartido.format());
        console.log("Ahora:", ahora.format());
        console.log("Offset Inicio:", primerPartido.utcOffset());
        console.log("Offset Ahora:", ahora.utcOffset());
        console.log("Abierta:", ahora.isBefore(primerPartido));

        res.json({
            abierta: ahora.isBefore(primerPartido),
            fechaPrimerPartido: primerPartido.format()
        });

    }catch(err){

        console.error(err);

        res.status(500).json({
            error: err.message
        });

    }

});

// ==========================================
// 🏆 TOP 4 - CONTROL DE CIERRE
// ==========================================

app.get('/top4', async (req, res) => {

    res.set("Cache-Control", "no-store");

    try {

        const jornada = Number(req.query.jornada);

        if (
            !Number.isInteger(jornada) ||
            jornada <= 0 ||
            jornada > 2147483647
        ) {

            return res.status(400).json({
                error: "Jornada inválida."
            });

        }

        const estado =
            await obtenerEstadoCierreJornada(jornada);

        const esAdmin =
            req.session?.esAdmin === true;

        if (!estado.bloqueada && !esAdmin) {

            return res.json([]);

        }

        const tabla = await fetchTabla(jornada);

        return res.json(tabla.slice(0, 4));

    } catch (error) {

        console.error(
            "❌ Error consultando TOP 4:",
            error
        );

        return res.status(500).json({
            error: "No se pudo consultar el TOP 4."
        });

    }

});

app.get('/campeon', async (req, res) => {
  try {

    const { jornada } = req.query;

    const campeones = await obtenerCampeon(jornada);

    res.json(campeones);

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error obteniendo campeón" });
  }
});

app.get('/historial-campeones', async (req, res) => {
  try {

    const result = await pool.query(`
      SELECT jornada, nombre, puntos
      FROM campeones
      ORDER BY jornada DESC
    `);

    res.json(result.rows);

  } catch (err) {
    console.error(err);
    res.status(500).json({
      error: 'Error obteniendo historial'
    });
  }
});

app.get('/ranking-historico', async (req, res) => {
  try {

    const result = await pool.query(`
      SELECT
        nombre,
        COUNT(*) AS titulos
      FROM campeones
      GROUP BY nombre
      ORDER BY titulos DESC, nombre ASC
    `);

    res.json(result.rows);

  } catch (err) {
    console.error(err);
    res.status(500).json({
      error: 'Error ranking'
    });
  }
});

app.get('/bolsa', async (req, res) => {
  try {

    const { jornada } = req.query;

    const result = await pool.query(`
      SELECT COUNT(DISTINCT envio_id) AS participantes
      FROM predicciones
      WHERE jornada = $1
    `, [jornada]);

    const participantes =
  parseInt(result.rows[0].participantes || 0);



    // 💰 Bolsa de premios según compras normales y promocionales
    const {
      recaudado,
      administracion,
      bolsaPremios
    } = await calcularBolsaPremios(jornada);


let primerLugar = 0;
let segundoLugar = 0;


// 👥 Hasta 750 participantes: un solo premio
if (participantes <= 750) {

  primerLugar = bolsaPremios;
  segundoLugar = 0;

}

// 👥 Desde 751 participantes: dos premios
else {

  primerLugar = bolsaPremios * 0.65;
  segundoLugar = bolsaPremios * 0.35;

}

// Una jornada vacía no se considera finalizada

const pendientes = await pool.query(`
    SELECT COUNT(*) AS total,
           COUNT(*) FILTER (
               WHERE goles_local IS NULL
                  OR goles_visitante IS NULL
           ) AS pendientes
    FROM partidos
    WHERE jornada = $1
`, [jornada]);

const jornadaTerminada =
    Number(pendientes.rows[0].total) > 0 &&
    Number(pendientes.rows[0].pendientes) === 0;

let campeones = [];

if (jornadaTerminada) {
    campeones = await obtenerCampeon(jornada);
}

    res.json({
  participantes,
  recaudado,
  administracion,
  bolsaPremios,
  primerLugar,
  segundoLugar,

  jornadaTerminada,

  campeones
});

  } catch (err) {

    console.error(err);

    res.status(500).json({
      error: err.message
    });
  }
});

// 🏆 CAMPEÓN (FIX duplicado)
app.post('/admin/cerrar-jornada', async (req, res) => {
  const { jornada } = req.body;

  const existe = await pool.query(
    `SELECT 1 FROM campeones WHERE jornada = $1`,
    [jornada]
  );

  if (existe.rows.length > 0) {
    return res.json({ msg: "Ya existe campeón" });
  }

  const tabla = await fetchTabla(jornada);

  if (tabla.length === 0) return res.json({});

  const ganador = tabla[0];

  await pool.query(`
    INSERT INTO campeones(jornada, nombre, puntos)
    VALUES($1,$2,$3)
  `, [jornada, ganador.nombre, ganador.puntos]);

  res.json(ganador);
});


// 🔥 RESULTADOS ADMIN (FIX integer)
app.post('/admin/resultados', async (req, res) => {
  const { resultados } = req.body;

  for (let r of resultados) {

    const gl = r.local === "" ? null : parseInt(r.local);
    const gv = r.visitante === "" ? null : parseInt(r.visitante);

    await pool.query(`
      UPDATE partidos
      SET goles_local = $1, goles_visitante = $2
      WHERE id = $3
    `, [gl, gv, r.partido_id]);
  }


res.json({ ok: true });

});

const limiteMisQuinielas = rateLimit({

  windowMs: 15 * 60 * 1000,

  limit: 10,

  standardHeaders: "draft-7",

  legacyHeaders: false,

  message: {
    ok: false,
    error: "Demasiadas consultas. Inténtalo nuevamente en 15 minutos."
  }

});


// ==========================================
// 🎟️ CONSULTAR MIS QUINIELAS
// ==========================================

app.post( "/consultar-mis-quinielas",
  limiteMisQuinielas,
  async (req, res) => {

    res.set("Cache-Control", "no-store");

    try {

      const { tipo, valor } = req.body || {};

      if (
        !["telefono", "folio"].includes(tipo) ||
        typeof valor !== "string" ||
        valor.length > 100
      ) {
        return res.status(400).json({
          ok: false,
          error: "Datos de consulta no válidos."
        });
      }

      const busqueda = valor.trim().toUpperCase();

      // 📱 Validar teléfono
      if (
        tipo === "telefono" &&
        !/^\d{10}$/.test(busqueda)
      ) {
        return res.status(400).json({
          ok: false,
          error: "Ingresa un número de 10 dígitos."
        });
      }

      // 🎟️ Validar folio
      if (
        tipo === "folio" &&
        !/^ING-\d+-(?:[A-F0-9]{12}|[A-F0-9]{20})$/.test(busqueda)
      ) {
        return res.status(400).json({
          ok: false,
          error: "Ingresa un folio válido."
        });
      }

      // 🔍 Seleccionar método de búsqueda
      const condicion = tipo === "telefono"
        ? "p.telefono = $1"
        : "f.folio = $1";

      const resultado = await pool.query(`
        SELECT
          p.jornada,
          p.envio_id,
          MAX(p.fecha_envio) AS fecha_registro,
          COUNT(DISTINCT p.partido_id)::int AS partidos,
          CASE
            WHEN BOOL_AND(p.estado_pago = 'Pagado')
              THEN 'Pagado'
            ELSE 'Pendiente'
          END AS estado_pago

        FROM predicciones p

        LEFT JOIN quinielas_folios f
          ON f.jornada = p.jornada
          AND f.envio_id = p.envio_id

        WHERE ${condicion}
          AND p.envio_id IS NOT NULL
          AND TRIM(p.envio_id) <> ''

        GROUP BY
          p.jornada,
          p.envio_id

        ORDER BY
          p.jornada DESC,
          MAX(p.fecha_envio) ASC,
          p.envio_id ASC

      `, [busqueda]);


// ==========================================
// ⚽ RECUPERAR PRONÓSTICOS Y RESULTADOS
// ==========================================

const detallesResultado = await pool.query(`
    SELECT
        p.jornada,
        p.envio_id,

        pa.id AS partido_id,
        pa.local,
        pa.visitante,
        pa.logo_local,
        pa.logo_visitante,
        pa.fecha,
        pa.orden,
        pa.liga,

        p.goles_local AS pronostico_local,
        p.goles_visitante AS pronostico_visitante,

        pa.goles_local AS resultado_local,
        pa.goles_visitante AS resultado_visitante,

        (
            SELECT MIN(partido.fecha)
            FROM partidos partido
            WHERE partido.jornada = p.jornada
        ) AS primer_partido

    FROM predicciones p

    INNER JOIN partidos pa
        ON pa.id = p.partido_id
        AND pa.jornada = p.jornada

    LEFT JOIN quinielas_folios f
        ON f.jornada = p.jornada
        AND f.envio_id = p.envio_id

    WHERE ${condicion}
        AND p.envio_id IS NOT NULL
        AND TRIM(p.envio_id) <> ''

    ORDER BY
        p.jornada DESC,
        p.envio_id,
        pa.orden,
        pa.id

`, [busqueda]);

const detallesPorQuiniela = new Map();

// 🔐 Consultar el estado real de cada semana

const estadosCierrePorJornada = new Map();

for (const partido of detallesResultado.rows) {

    const jornadaNumero = Number(partido.jornada);

    if (!estadosCierrePorJornada.has(jornadaNumero)) {

        const estadoCierre =
            await obtenerEstadoCierreJornada(
                jornadaNumero
            );

        estadosCierrePorJornada.set(
            jornadaNumero,
            estadoCierre
        );

    }

    const clave = JSON.stringify([
        jornadaNumero,
        partido.envio_id
    ]);

    if (!detallesPorQuiniela.has(clave)) {

        const estadoCierre =
            estadosCierrePorJornada.get(
                jornadaNumero
            );

        const cerrada = estadoCierre.bloqueada;

        detallesPorQuiniela.set(clave, {
            cerrada,
            visible: tipo === "folio" || cerrada,
            puntos: 0,
            exactos: 0,
            tendencias: 0,
            incorrectos: 0,
            pendientes: 0,
            pronosticos: []
        });

    }

    const detalle = detallesPorQuiniela.get(clave);

    // 🔒 No revelar pronósticos por teléfono
    // antes del cierre de la semana.
    if (!detalle.visible) continue;

    const tieneResultado =
        partido.resultado_local !== null &&
        partido.resultado_visitante !== null;

    let puntos = 0;
    let estado = "pendiente";

    if (tieneResultado) {

        puntos = calcularPuntos(
            {
                goles_local: partido.resultado_local,
                goles_visitante: partido.resultado_visitante
            },
            {
                goles_local: partido.pronostico_local,
                goles_visitante: partido.pronostico_visitante
            }
        );

        if (puntos === 2) {

            estado = "exacto";
            detalle.exactos++;

        } else if (puntos === 1) {

            estado = "tendencia";
            detalle.tendencias++;

        } else {

            estado = "incorrecto";
            detalle.incorrectos++;

        }

    } else {

        detalle.pendientes++;

    }

    detalle.puntos += puntos;

    detalle.pronosticos.push({

        partido_id: partido.partido_id,

        local: partido.local,
        visitante: partido.visitante,

        logo_local: partido.logo_local,
        logo_visitante: partido.logo_visitante,

        liga: partido.liga,
        fecha: partido.fecha,

        pronostico_local: partido.pronostico_local,
        pronostico_visitante: partido.pronostico_visitante,

        resultado_local: partido.resultado_local,
        resultado_visitante: partido.resultado_visitante,

        puntos: tieneResultado ? puntos : null,
        estado

    });

}


      // 📅 Organizar por semanas
      const semanas = new Map();

      for (const fila of resultado.rows) {

        const jornada = Number(fila.jornada);

        if (!semanas.has(jornada)) {
          semanas.set(jornada, {
            jornada,
            total: 0,
            quinielas: []
          });
        }

        const semana = semanas.get(jornada);

        semana.total++;

        const clave = JSON.stringify([
    Number(fila.jornada),
    fila.envio_id
]);

const detalle = detallesPorQuiniela.get(clave);

const quiniela = {
    numero: semana.total,
    partidos: fila.partidos,

    cerrada: detalle?.cerrada ?? false,
    pronosticos_visibles: detalle?.visible ?? false,

    puntos: detalle?.visible
        ? detalle.puntos
        : null,

    exactos: detalle?.visible
        ? detalle.exactos
        : null,

    tendencias: detalle?.visible
        ? detalle.tendencias
        : null,

    incorrectos: detalle?.visible
        ? detalle.incorrectos
        : null,

    pendientes: detalle?.visible
        ? detalle.pendientes
        : null,

    pronosticos: detalle?.visible
        ? detalle.pronosticos
        : []
};

        // 🔒 Información adicional solo por folio
        if (tipo === "folio") {
          quiniela.folio = busqueda;
          quiniela.fecha_registro = fila.fecha_registro;
          quiniela.estado_pago = fila.estado_pago;
        }

        semana.quinielas.push(quiniela);

      }

      return res.json({
        ok: true,
        tipo,
        total: resultado.rows.length,
        semanas: Array.from(semanas.values())
      });

    } catch (error) {

      console.error(
        "❌ Error consultando mis quinielas:",
        error
      );

      return res.status(500).json({
        ok: false,
        error: "No fue posible realizar la consulta."
      });

    }

  }
);

// ==========================================
// 🔐 BASE DE DATOS CONTROL DE CIERRE
// ==========================================

async function prepararControlCierreJornadas() {

    await pool.query(`

        CREATE TABLE IF NOT EXISTS control_cierre_jornadas (

            jornada INTEGER PRIMARY KEY,

            modo VARCHAR(15) NOT NULL
                DEFAULT 'automatico',

            fecha_cierre_manual TIMESTAMPTZ,

            actualizado_en TIMESTAMPTZ NOT NULL
                DEFAULT NOW(),

            CHECK (
                modo IN (
                    'automatico',
                    'abierta',
                    'cerrada'
                )
            )

        );

    `);

    console.log(
        "🔐 Control de cierre de jornadas preparado."
    );

}

// ==========================================
// 🔐 ESTADO CENTRAL DE APERTURA Y CIERRE
// ==========================================

async function obtenerEstadoCierreJornada(
    jornada,
    db = pool
) {

    const numeroJornada = Number(jornada);

    if (
        !Number.isInteger(numeroJornada) ||
        numeroJornada <= 0
    ) {

        throw new Error("Jornada inválida.");

    }

    const resultado = await db.query(`

        SELECT

            (
                SELECT MIN(fecha)
                FROM partidos
                WHERE jornada = $1
            ) AS primer_partido,

            COALESCE(
                c.modo,
                'automatico'
            ) AS modo,

            c.fecha_cierre_manual,

            c.actualizado_en

        FROM (SELECT $1::INTEGER AS jornada) j

        LEFT JOIN control_cierre_jornadas c
            ON c.jornada = j.jornada

    `, [numeroJornada]);

    const datos = resultado.rows[0];

    const ahora = moment.tz(
        "America/Mexico_City"
    );

    const modo = datos.modo;

    let primerPartido = null;
    let limiteAutomatico = null;
    let limiteEfectivo = null;

    let bloqueada = false;
    let partidoIniciado = false;

    if (datos.primer_partido) {

        primerPartido = moment.tz(
            datos.primer_partido,
            "YYYY-MM-DD HH:mm:ss",
            "America/Mexico_City"
        );

        if (!primerPartido.isValid()) {

            throw new Error(
                "Fecha del primer partido inválida."
            );

        }

        limiteAutomatico =
            primerPartido.clone().subtract(2, "hours");

        partidoIniciado =
            ahora.valueOf() >= primerPartido.valueOf();

    }

    // ==========================================
    // 🔒 CIERRE MANUAL
    // ==========================================

    if (modo === "cerrada") {

        bloqueada = true;

        limiteEfectivo = datos.fecha_cierre_manual
            ? moment(datos.fecha_cierre_manual)
                .tz("America/Mexico_City")
            : null;

    }

    // ==========================================
    // 🔓 APERTURA MANUAL
    // ==========================================

    else if (modo === "abierta") {

        limiteEfectivo = primerPartido;

        bloqueada = partidoIniciado;

    }

    // ==========================================
    // ⏰ CIERRE AUTOMÁTICO
    // ==========================================

    else {

        limiteEfectivo = limiteAutomatico;

        bloqueada = limiteAutomatico
            ? ahora.valueOf() >= limiteAutomatico.valueOf()
            : false;

    }

    return {

        jornada: numeroJornada,

        modo,

        bloqueada,

        estado: bloqueada
            ? "cerrada"
            : "abierta",

        tiene_partidos: Boolean(primerPartido),

        partido_iniciado: partidoIniciado,

        puede_abrir:
            Boolean(primerPartido) && !partidoIniciado,

        primer_partido: primerPartido
            ? primerPartido.format()
            : null,

        limite_automatico: limiteAutomatico
            ? limiteAutomatico.format()
            : null,

        limite: limiteEfectivo
            ? limiteEfectivo.format()
            : null,

        actualizado_en: datos.actualizado_en,

        ahora: ahora.format()

    };

}

// ==========================================
// 🔐 ADMIN - CONSULTAR CONTROL DE CIERRE
// ==========================================

app.get(
    "/admin/control-cierre",
    verificarAdmin,
    async (req, res) => {

        res.set("Cache-Control", "no-store");

        try {

            const jornada = Number(req.query.jornada);

            if (
                !Number.isSafeInteger(jornada) ||
                jornada <= 0 ||
                jornada > 2147483647
            ) {

                return res.status(400).json({
                    ok: false,
                    error: "Selecciona una semana válida."
                });

            }

            const estado =
                await obtenerEstadoCierreJornada(jornada);

            return res.json({
                ok: true,
                ...estado
            });

        } catch (error) {

            console.error(
                "❌ Error consultando control de cierre:",
                error
            );

            return res.status(500).json({
                ok: false,
                error: "No se pudo consultar la jornada."
            });

        }

    }
);

// ==========================================
// 🔐 ADMIN - MODIFICAR CONTROL DE CIERRE
// ==========================================

app.post(
    "/admin/control-cierre",
    verificarAdmin,
    async (req, res) => {

        res.set("Cache-Control", "no-store");

        // 🔒 Validar origen de la solicitud

        const origen = req.get("Origin");

        if (
            !origen ||
            origen !== `${req.protocol}://${req.get("host")}`
        ) {

            return res.status(403).json({
                ok: false,
                error: "Origen no autorizado."
            });

        }

        const jornada = Number(req.body?.jornada);
        const modo = req.body?.modo;

        // Validar jornada

        if (
            !Number.isSafeInteger(jornada) ||
            jornada <= 0 ||
            jornada > 2147483647
        ) {

            return res.status(400).json({
                ok: false,
                error: "Semana inválida."
            });

        }

        // Validar modo de cierre

        if (
            !["automatico", "abierta", "cerrada"]
                .includes(modo)
        ) {

            return res.status(400).json({
                ok: false,
                error: "Modo de cierre inválido."
            });

        }

        let client;

        try {

            client = await pool.connect();

            await client.query("BEGIN");

            // 🔒 Evitar modificaciones simultáneas

            await client.query(`
                SELECT pg_advisory_xact_lock(
                    72601,
                    $1::INTEGER
                )
            `, [jornada]);

            const estadoActual =
                await obtenerEstadoCierreJornada(
                    jornada,
                    client
                );

            // Validar que existan partidos

            if (!estadoActual.tiene_partidos) {

                await client.query("ROLLBACK");

                return res.status(409).json({
                    ok: false,
                    error: "Esta semana no tiene partidos registrados."
                });

            }

            // 🔒 Impedir apertura después del primer partido

            if (
                modo === "abierta" &&
                !estadoActual.puede_abrir
            ) {

                await client.query("ROLLBACK");

                return res.status(409).json({
                    ok: false,
                    error: "El primer partido ya comenzó. No se puede reabrir esta semana."
                });

            }

            // Evitar reiniciar la fecha de cierre
            // al presionar nuevamente el mismo botón

            if (estadoActual.modo === modo) {

                await client.query("COMMIT");

                return res.json({
                    ok: true,
                    mensaje: "La semana ya tiene esta configuración.",
                    ...estadoActual
                });

            }

            // Guardar configuración de la semana

            await client.query(`

                INSERT INTO control_cierre_jornadas (

                    jornada,
                    modo,
                    fecha_cierre_manual,
                    actualizado_en

                )

                VALUES (

                    $1,
                    $2,

                    CASE
                        WHEN $2 = 'cerrada'
                        THEN NOW()
                        ELSE NULL
                    END,

                    NOW()

                )

                ON CONFLICT (jornada)

                DO UPDATE SET

                    modo = EXCLUDED.modo,

                    fecha_cierre_manual =
                        EXCLUDED.fecha_cierre_manual,

                    actualizado_en = NOW()

            `, [jornada, modo]);

            const nuevoEstado =
                await obtenerEstadoCierreJornada(
                    jornada,
                    client
                );

            await client.query("COMMIT");

            const mensajes = {

                abierta:
                    "Semana abierta manualmente.",

                cerrada:
                    "Semana cerrada manualmente.",

                automatico:
                    "Cierre automático restablecido."

            };

            console.log(
                `🔐 Semana ${jornada}: ${modo}`
            );

            return res.json({

                ok: true,

                mensaje: mensajes[modo],

                ...nuevoEstado

            });

        } catch (error) {

            if (client) {

                try {

                    await client.query("ROLLBACK");

                } catch (rollbackError) {

                    console.error(
                        "Error al revertir cierre:",
                        rollbackError
                    );

                }

            }

            console.error(
                "❌ Error modificando control de cierre:",
                error
            );

            return res.status(500).json({

                ok: false,

                error: "No se pudo modificar el estado de la semana."

            });

        } finally {

            if (client) client.release();

        }

    }
);

// ==========================================
// 🔥 LÍMITE DE APERTURA Y CIERRE
// ==========================================

app.get('/limite', async (req, res) => {

    try {

        const jornada = Number(req.query.jornada);

        if (
            !Number.isInteger(jornada) ||
            jornada <= 0
        ) {

            return res.status(400).json({
                error: "Jornada inválida."
            });

        }

        const estado =
            await obtenerEstadoCierreJornada(jornada);

        res.set("Cache-Control", "no-store");

        return res.json(estado);

    } catch (error) {

        console.error(
            "❌ Error al consultar el cierre:",
            error
        );

        return res.status(500).json({
            error: "No se pudo consultar el cierre."
        });

    }

});



/* ==========================================
   🚨 RESET TOTAL - CONSERVAR USUARIOS
========================================== */

const TABLAS_RESET_TOTAL = [
    'compras_quinielas_envios',
    'compras_quinielas',
    'compras_admin_unicas',
    'finanzas_premios',
    'quinielas_folios',
    'control_cierre_jornadas',
    'predicciones',
    'partidos',
    'campeones',
    'promociones',
    'liguilla_pagos_auditoria',
    'liguilla_comprobantes',
    'liguilla_participantes',
    'liguilla_sorteos',
    'liguilla_equipos',
    'liguilla_grupos'
];

app.post('/reset', verificarAdmin, async (req, res) => {

    if (process.env.RESET_TOTAL_HABILITADO !== 'SI') {
        return res.status(403).json({
            ok: false,
            error: 'RESET deshabilitado.'
        });
    }

    const password = req.body?.password;

    if (
        !process.env.ADMIN_PASSWORD ||
        typeof password !== 'string' ||
        password !== process.env.ADMIN_PASSWORD
    ) {
        return res.status(403).json({
            ok: false,
            error: 'Contraseña incorrecta.'
        });
    }

    // 🔒 Confirmación obligatoria de reinicio

if (req.body?.confirmacion !== 'REINICIAR TEMPORADA') {

    return res.status(400).json({
        ok: false,
        error: 'Confirmación de reinicio incorrecta.'
    });

}

    let client;

    try {

        client = await pool.connect();

        await client.query('BEGIN');

        await client.query(
            "SET LOCAL lock_timeout = '10s'"
        );

        // 🔒 Proteger los usuarios durante el RESET
        await client.query(
            'LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE'
        );

        // 📲 Contabilizar usuarios y teléfonos
        const contarContactos = async () => {

            const r = await client.query(`
                SELECT COUNT(*) AS usuarios,
                       COUNT(*) FILTER (
                           WHERE telefono IS NOT NULL
                             AND TRIM(telefono) <> ''
                       ) AS telefonos
                FROM users
            `);

            return r.rows[0];

        };

        const antes = await contarContactos();

        // 🧹 Eliminar información de temporada.
        // La tabla users NO se elimina.

        await client.query(
            'TRUNCATE TABLE ' +
            TABLAS_RESET_TOTAL.join(', ') +
            ' RESTART IDENTITY RESTRICT'
        );

        // 🏆 Preparar nuevamente Liguilla

        await client.query(`
            INSERT INTO liguilla_grupos
                (id, nombre, cupos, precio, premio, estado)
            VALUES
                (
                    1,
                    'Liguilla El Inge - Grupo 1',
                    8,
                    200,
                    1600,
                    'preparacion'
                )
        `);

        // 📲 Preparar nuevos recordatorios.
        // Conservar nombres, teléfonos e IDs.

        await client.query(`
            UPDATE users
            SET recordatorio_enviado = FALSE,
                fecha_recordatorio = NULL
        `);

        // 🔒 Verificar que los contactos siguen intactos

        const despues = await contarContactos();

        if (
            antes.usuarios !== despues.usuarios ||
            antes.telefonos !== despues.telefonos
        ) {
            throw new Error(
                'Los conteos de contactos cambiaron.'
            );
        }

        await client.query('COMMIT');

        console.log(
            '✅ RESET COMPLETADO. Contactos conservados:',
            despues
        );

        return res.json({
            ok: true,
            mensaje: 'Reinicio de temporada completado.',
            jornada: 1,
            usuarios_conservados: Number(despues.usuarios),
            telefonos_conservados: Number(despues.telefonos)
        });

    } catch (err) {

        if (client) {
            await client.query('ROLLBACK').catch(() => {});
        }

        console.error('❌ Error en RESET:', err);

        return res.status(500).json({
            ok: false,
            error: 'No se pudo completar el reinicio.'
        });

    } finally {

        if (client) client.release();

    }

});


app.post('/admin/partidos', async (req, res) => {
  let {
    local,
    visitante,
    fecha,
    jornada,
    liga,
    logo_local,
    logo_visitante
  } = req.body;

  local = local.trim();
  visitante = visitante.trim();
  liga = liga ? liga.trim() : null;

  // FIX HORARIO MEXICO
  const fechaMexico = moment
  .tz(fecha, "YYYY-MM-DDTHH:mm", "America/Mexico_City")
  .format("YYYY-MM-DD HH:mm:ss");

console.log("Fecha recibida:", fecha);
console.log("Fecha México:", fechaMexico);
  try {

    // Obtener el siguiente orden de la jornada
const ordenResult = await pool.query(
  `
  SELECT COALESCE(MAX(orden), 0) + 1 AS siguiente
  FROM partidos
  WHERE jornada = $1
  `,
  [jornada]
);

const orden = Number(ordenResult.rows[0].siguiente);



if (!Number.isInteger(orden) || orden <= 0) {
  throw new Error("No se pudo calcular el orden del partido.");
}

    await pool.query(`
  INSERT INTO partidos
  (
    local,
    visitante,
    fecha,
    jornada,
    orden,
    liga,
    logo_local,
    logo_visitante
  )
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
`, [
  local,
  visitante,
  fechaMexico,
  jornada,
  orden,
  liga || null,
  logo_local || null,
  logo_visitante || null
]);

    res.json({ ok: true });

  } catch (err) {
    console.error("🔥 ERROR REAL:", err.message);
    res.status(500).json({ error: err.message });
  }
});


/* ==========================================
   💾 RESPALDO COMPLETO - QUINIELAS EL INGE
========================================== */

app.get('/backup', verificarAdmin, async (req, res) => {

    let client;

    try {

        client = await pool.connect();

        await client.query(
            'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
        );

        const backup = {
            fecha: new Date().toISOString(),
            formato: 'inge-backup-v2'
        };

        for (const tabla of ['users', ...TABLAS_RESET_TOTAL]) {

            const sql = tabla === 'liguilla_comprobantes'
                ? `SELECT id, participante_id,
                          encode(imagen, 'base64') AS imagen_base64,
                          tipo_archivo, tamano_bytes, creado_en
                   FROM liguilla_comprobantes`
                : 'SELECT * FROM ' + tabla;

            const resultado = await client.query(sql);

            backup[tabla] = resultado.rows;

        }

        await client.query('COMMIT');

        res.set('Cache-Control', 'no-store');

        return res.json(backup);

    } catch (err) {

        if (client) {
            await client.query('ROLLBACK').catch(() => {});
        }

        console.error('Error de respaldo:', err);

        return res.status(500).json({
            error: 'No se pudo generar el respaldo.'
        });

    } finally {

        if (client) client.release();

    }

});


/* ============================================
   PDF TABLA GENERAL - QUINIELAS EL INGE
   FORMATO CARTA VERTICAL
============================================ */

app.get('/admin/exportar-pdf', verificarAdmin, async (req, res) => {
  try {
    const jornada = Number(req.query.jornada);

    if (!Number.isInteger(jornada) || jornada < 1) {
      return res.status(400).send('Jornada no válida');
    }

    const resultadoPartidos = await pool.query(`
      SELECT id, local, visitante, logo_local, logo_visitante,
             goles_local, goles_visitante
      FROM partidos
      WHERE jornada = $1
      ORDER BY COALESCE(orden, 999), id
    `, [jornada]);

    const partidos = resultadoPartidos.rows;

    if (!partidos.length) {
      return res.status(404).send('No hay partidos registrados');
    }

    const resultadoPronosticos = await pool.query(`
      SELECT pr.envio_id, u.nombre, pr.partido_id,
             pr.goles_local, pr.goles_visitante
      FROM predicciones pr
      JOIN users u ON u.id = pr.user_id
      WHERE pr.jornada = $1
      ORDER BY pr.envio_id
    `, [jornada]);

    const participantes = new Map();

    for (const pr of resultadoPronosticos.rows) {
      if (!participantes.has(pr.envio_id)) {
        participantes.set(pr.envio_id, {
          nombre: pr.nombre,
          pronosticos: new Map(),
          puntos: 0
        });
      }

      participantes.get(pr.envio_id)
        .pronosticos.set(Number(pr.partido_id), pr);
    }

    const tabla = [...participantes.values()];


    // CALCULAR BOLSA DE PREMIOS
    // Compras normales: 80% a premios
    // Compras promocionales: 100% a premios

    const {
      bolsaPremios: bolsaPremiosPDF
    } = await calcularBolsaPremios(jornada);



const bolsaFormateada = bolsaPremiosPDF.toLocaleString('es-MX', {
  style: 'currency',
  currency: 'MXN',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0
});

    for (const jugador of tabla) {
      for (const partido of partidos) {
        const pr = jugador.pronosticos.get(Number(partido.id));

        if (!pr || partido.goles_local == null ||
            partido.goles_visitante == null) continue;

        jugador.puntos += calcularPuntos(partido, pr);
      }
    }

    tabla.sort((a, b) =>
      b.puntos - a.puntos ||
      a.nombre.localeCompare(b.nombre, 'es')
    );

    // GANADORES SOLO CUANDO TODOS LOS PARTIDOS TERMINEN
const jornadaTerminada = partidos.every(p =>
  p.goles_local != null && p.goles_visitante != null
);

// Obtener puntuaciones distintas de mayor a menor
const puntuaciones = [
  ...new Set(tabla.map(jugador => jugador.puntos))
].sort((a, b) => b - a);

const primerPuntaje = puntuaciones[0];
const segundoPuntaje = puntuaciones[1];

const primerosLugares = jornadaTerminada
  ? tabla.filter(j => j.puntos === primerPuntaje)
  : [];

const segundosLugares = jornadaTerminada
  ? tabla.filter(j => j.puntos === segundoPuntaje)
  : [];

    // Descargar logos compatibles con PDFKit
    const logos = new Map();

    async function obtenerLogo(url) {
      if (!url || typeof url !== 'string') return null;
      if (logos.has(url)) return logos.get(url);

      let imagen = null;

      try {
        const direccion = new URL(url);

        if (direccion.protocol === 'https:') {

  // Fetch exclusivo para los logos del PDF
  const { default: fetchPDF } = await import('node-fetch');

  const respuesta = await fetchPDF(url, {
    timeout: 6000,
    headers: {
      Accept: 'image/png,image/jpeg'
    }
  });

          const tipo = respuesta.headers.get('content-type') || '';
          const largo = Number(
            respuesta.headers.get('content-length') || 0
          );

          if (respuesta.ok &&
              /image\/(png|jpeg|jpg)/i.test(tipo) &&
              largo <= 1000000) {
            const buffer = Buffer.from(await respuesta.arrayBuffer());
            if (buffer.length <= 1000000) {
              imagen = buffer;
            }
          }
        }
      } catch (error) {
        console.log('Logo no disponible:', error.message);
      }

      logos.set(url, imagen);
      return imagen;
    }

    for (const p of partidos) {
      await obtenerLogo(p.logo_local);
      await obtenerLogo(p.logo_visitante);
    }
const fs = require('fs');

const rutaLogoInge = path.join(__dirname, 'public', 'logo2.png');

const logoIngeDisponible = fs.existsSync(rutaLogoInge);

    const doc = new PDFDocument({
      size: 'LETTER',
      layout: 'portrait',
      margin: 20,
      bufferPages: true,
      autoFirstPage: true
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Resultados-Semana-${jornada}.pdf"`
    );

    doc.pipe(res);

    const AZUL = '#102B50';
    const DORADO = '#F3C84B';
    const VERDE = '#24A148';
    const AMARILLO = '#F8C53A';
    const ROJO = '#D83B40';
    const GRIS = '#B7BDC8';
    const BLANCO = '#FFFFFF';

    const margen = 20;
    const anchoPagina = doc.page.width - margen * 2;
    const anchoNombre = 116;
    const anchoPuntos = 38;
    const anchoPartido =
      (anchoPagina - anchoNombre - anchoPuntos) /
      partidos.length;

    const alturaFila = 23;

// Espacio reservado para ganadores
const mostrarGanadores = jornadaTerminada && tabla.length > 0;

const textoPrimeros = primerosLugares
  .map(j => j.nombre)
  .join(', ');

const textoSegundos = segundosLugares
  .map(j => j.nombre)
  .join(', ');

const alturaGanadores = mostrarGanadores
  ? 66
  : 0;

const inicioFilas = 192 + alturaGanadores;

    const limiteInferior = doc.page.height - 45;

    function textoCorto(texto, maximo) {
      const valor = String(texto || '');
      return valor.length > maximo
        ? valor.slice(0, maximo - 1) + '.'
        : valor;
    }

    function pintarLogo(url, x, y, nombre) {
      const imagen = logos.get(url);

      if (imagen) {
        try {
          doc.image(imagen, x, y, {
            fit: [22, 22],
            align: 'center'
          });
          return;
        } catch (error) {
          // Usar abreviatura si PDFKit no admite el logo
        }
      }

      doc.fillColor(BLANCO)
        .font('Helvetica-Bold')
        .fontSize(5)
        .text(
          textoCorto(nombre, 3).toUpperCase(),
          x - 1, y + 3,
          { width: 15, align: 'center' }
        );
    }

    function encabezado() {
      doc.rect(0, 0, doc.page.width, 80).fill(AZUL);
// LOGO DE QUINIELAS EL INGE - TODAS LAS PÁGINAS
if (logoIngeDisponible) {
  try {
    doc.image(rutaLogoInge, doc.page.width - 88, 12, {
      fit: [55, 55],
      align: 'center',
      valign: 'center'
    });
  } catch (error) {
    console.log('No se pudo mostrar el logo:', error.message);
  }
}

      doc.fillColor(BLANCO)
        .font('Helvetica-Bold')
        .fontSize(19)
        .text('QUINIELAS EL INGE', 20, 18, {
          align: 'center'
        });


      doc.fillColor(DORADO)
  .fontSize(11)
  .text(`TABLA DE RESULTADOS - SEMANA ${jornada}`,
    20, 47, { align: 'center' });

// BOLSA EN JUEGO
doc.fillColor('#FFD700')
  .font('Helvetica-Bold')
  .fontSize(13)
  .text(
    `BOLSA EN JUEGO: ${bolsaFormateada}`,
    margen,
    62,
    {
      width: anchoPagina,
      align: 'center',
      lineBreak: false
    }
  );

// Leyenda de colores
const leyenda = [
        { color: VERDE, texto: '2 PUNTOS' },
        { color: AMARILLO, texto: '1 PUNTO' },
        { color: ROJO, texto: '0 PUNTOS' },
        { color: GRIS, texto: 'PENDIENTE' }
      ];

      let lx = 68;

      for (const item of leyenda) {
        doc.roundedRect(lx, 85, 11, 11, 2)
          .fill(item.color);

        doc.fillColor(AZUL)
          .font('Helvetica-Bold')
          .fontSize(7)
          .text(item.texto, lx + 15, 87, {
            width: 80
          });

        lx += 125;
      }
// CUADRO DE GANADORES - REPETIDO EN TODAS LAS PÁGINAS
if (mostrarGanadores) {
  const yGanadores = 105;

  doc.roundedRect(
    margen,
    yGanadores,
    anchoPagina,
    62,
    6
  ).fill('#EAF1F8');

  doc.fillColor(AZUL)
    .font('Helvetica-Bold')
    .fontSize(10)
    .text('GANADORES OFICIALES', margen + 8, yGanadores + 5, {
      width: anchoPagina - 16,
      align: 'center'
    });

  doc.fillColor('#A47A12')
    .font('Helvetica-Bold')
    .fontSize(8)
    .text(
      `1ER LUGAR (${primerPuntaje} PTS): ${textoPrimeros}`,
      margen + 10,
      yGanadores + 23,
      {
        width: anchoPagina - 20,
        height: 15,
        ellipsis: true
      }
    );

  if (segundosLugares.length) {
    doc.fillColor('#52657A')
      .font('Helvetica-Bold')
      .fontSize(8)
      .text(
        `2DO LUGAR (${segundoPuntaje} PTS): ${textoSegundos}`,
        margen + 10,
        yGanadores + 42,
        {
          width: anchoPagina - 20,
          height: 15,
          ellipsis: true
        }
      );
  }
}

      // Encabezado de partidos
    
      // ENCABEZADO COMPACTO:
      // LOGO LOCAL | RESULTADO O VS | LOGO VISITANTE

      const yEncabezado = 108 + alturaGanadores;
      const altoEncabezado = 76;

      doc.rect(
        margen,
        yEncabezado,
        anchoPagina,
        altoEncabezado
      ).fill(AZUL);

      // Título de la primera columna
      doc.fillColor(BLANCO)
        .font('Helvetica-Bold')
        .fontSize(8)
        .text(
          'PARTICIPANTE',
          margen + 5,
          yEncabezado + 34,
          {
            width: anchoNombre - 8
          }
        );

      // Logos y marcadores de los partidos
      // LOGOS VERTICALES Y MARCADOR CENTRADO
partidos.forEach((p, i) => {

  const x = margen + anchoNombre + i * anchoPartido;
  const centro = x + anchoPartido / 2;

  const finalizado =
    p.goles_local != null &&
    p.goles_visitante != null;

  const resultado = finalizado
    ? `${p.goles_local}-${p.goles_visitante}`
    : 'VS';

  // Escudos de 24 puntos, centrados
  const tamanoLogo = Math.min(24, anchoPartido - 6);
  const xLogo = centro - tamanoLogo / 2;

  // LOGO LOCAL - ARRIBA
  pintarLogo(
    p.logo_local,
    xLogo,
    yEncabezado + 5,
    p.local
  );

  // MARCADOR - EN MEDIO
  doc.fillColor(finalizado ? DORADO : BLANCO)
    .font('Helvetica-Bold')
    .fontSize(9)
    .text(
      resultado,
      x + 2,
      yEncabezado + 34,
      {
        width: anchoPartido - 4,
        align: 'center'
      }
    );

  // LOGO VISITANTE - ABAJO
  pintarLogo(
    p.logo_visitante,
    xLogo,
    yEncabezado + 48,
    p.visitante
  );

});

      // Título de la última columna
          doc.fillColor(DORADO)
        .font('Helvetica-Bold')
        .fontSize(9)
        .text(
          'PTS',
          margen + anchoPagina - anchoPuntos,
          yEncabezado + 34,
          {
            width: anchoPuntos,
            align: 'center'
          }
        );

      doc.y = inicioFilas;
    }

    encabezado();

    let y = inicioFilas;

    tabla.forEach((jugador, indice) => {
      if (y + alturaFila > limiteInferior) {
        doc.addPage();
        encabezado();
        y = inicioFilas;
      }

      const fondo = indice % 2 === 0
        ? '#EDF2F8'
        : BLANCO;

      doc.rect(margen, y, anchoPagina, alturaFila)
        .fill(fondo);

      doc.fillColor(AZUL)
        .font('Helvetica-Bold')
        .fontSize(7.5)
        .text(
          `${indice + 1}. ${jugador.nombre}`,
          margen + 4,
          y + 7,
          {
            width: anchoNombre - 7,
            ellipsis: true,
            lineBreak: false
          }
        );

      partidos.forEach((partido, i) => {
        const x = margen + anchoNombre + i * anchoPartido;
        const pr = jugador.pronosticos.get(Number(partido.id));

        let marcador = '-';
        let color = GRIS;
        let puntos = null;

        if (pr) {
          marcador = `${pr.goles_local}-${pr.goles_visitante}`;

          if (partido.goles_local != null &&
              partido.goles_visitante != null) {
            puntos = calcularPuntos(partido, pr);

            color = puntos === 2 ? VERDE
              : puntos === 1 ? AMARILLO
              : ROJO;
          }
        }

        doc.roundedRect(
          x + 2,
          y + 3,
          Math.max(1, anchoPartido - 4),
          17,
          3
        ).fill(color);

        doc.fillColor(
          puntos === 1 || puntos === null
            ? '#172033'
            : BLANCO
        )
          .font('Helvetica-Bold')
          .fontSize(8)
          .text(marcador, x + 2, y + 7, {
            width: anchoPartido - 4,
            align: 'center'
          });
      });

      doc.fillColor(AZUL)
        .font('Helvetica-Bold')
        .fontSize(10)
        .text(
          String(jugador.puntos),
          margen + anchoPagina - anchoPuntos,
          y + 6,
          {
            width: anchoPuntos,
            align: 'center'
          }
        );

      y += alturaFila;
    });

    // Número de página en todas las hojas
    const rango = doc.bufferedPageRange();

    for (let i = rango.start; i < rango.start + rango.count; i++) {
      doc.switchToPage(i);

      doc.fillColor('#697386')
        .font('Helvetica')
        .fontSize(8)
        .text(
          `quinielasinge.com  |  Página ${i + 1} de ${rango.count}`,
          margen,
          doc.page.height - 30,
          {
            width: anchoPagina,
            align: 'center'
          }
        );
    }

    doc.end();

  } catch (error) {
    console.error('ERROR PDF:', error);

    if (!res.headersSent) {
      res.status(500).send('Error al generar PDF');
    } else {
      res.destroy(error);
    }
  }
});


app.get('/exportar-excel', verificarAdmin, async (req, res) => {
  const jornada = req.query.jornada || 1;

  try {

    const workbook = new ExcelJS.Workbook();

    workbook.creator = "Quinielas El Inge";
    workbook.company = "Quinielas El Inge";
    workbook.subject = `Semana ${jornada}`;
    workbook.title = `Resultados Semana ${jornada}`;

    const sheet = workbook.addWorksheet(`Semana ${jornada}`);
    sheet.properties.defaultRowHeight = 22;

    // =========================================
// CONFIGURACIÓN DE LA HOJA
// =========================================

sheet.views = [
  {
    state: "frozen",
    xSplit: 1,
    ySplit: 12
  }
];

sheet.pageSetup = {
  orientation: "landscape",
  fitToPage: true,
  fitToWidth: 1,
  fitToHeight: 0,
  margins: {
    left: 0.25,
    right: 0.25,
    top: 0.35,
    bottom: 0.35,
    header: 0.2,
    footer: 0.2
  }
};





    // 🔥 obtener datos directo DB
   const partidosResult = await pool.query(`
    SELECT *
    FROM partidos
    WHERE jornada = $1
    ORDER BY
      COALESCE(orden, 999),
      id
`, [jornada]);

    const partidos = partidosResult.rows;

    const sinOrden = partidosResult.rows.filter(p => p.orden == null);

if (sinOrden.length > 0) {

    return res.status(400).json({
        error: true,
        mensaje:
            `La jornada ${jornada} tiene ${sinOrden.length} partidos sin orden asignado.`
    });
}

    const tabla = await fetchTabla(jornada);

    if (!tabla || tabla.length === 0) {
      return res.status(400).send("No hay datos para exportar");
    }

    // =========================================
// DATOS DE PREMIOS
// =========================================

const bolsaResult = await pool.query(`
SELECT COUNT(DISTINCT envio_id) AS participantes
FROM predicciones
WHERE jornada = $1
`, [jornada]);

const participantes = parseInt(
  bolsaResult.rows[0].participantes || 0
);



// 💰 Bolsa de premios con promociones
// Precio normal: 80% a premios
// Con promoción: 100% a premios

const {
  bolsaPremios
} = await calcularBolsaPremios(jornada);


let premioPrimerLugar = 0;

if (participantes <= 750) {
  premioPrimerLugar = bolsaPremios;
} else {
  premioPrimerLugar = bolsaPremios * 0.65;
}

    // =========================================
// ENCABEZADO
// =========================================

// Espacio superior
sheet.addRow([]);
sheet.addRow([]);

// Título
sheet.mergeCells("A3:K3");

const titulo = sheet.getCell("A3");

titulo.value = `🏆 PREMIOS SEMANA ${jornada}`;

titulo.font = {
  bold: true,
  size: 18,
  color: { argb: "FFFFFFFF" }
};

titulo.alignment = {
  horizontal: "center",
  vertical: "middle"
};

titulo.fill = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FF1F4E78" }
};

titulo.border = {
  top: { style: "medium" },
  bottom: { style: "medium" },
  left: { style: "medium" },
  right: { style: "medium" }
};

// =========================================
// PREMIO + LOGO
// =========================================

// TEXTO DEL PREMIO
sheet.mergeCells("C5:I7");

const premio = sheet.getCell("C5");

premio.value = [
    "🥇 Primer Lugar",
    `$${premioPrimerLugar.toLocaleString()} MXN`,
    participantes <= 750
        ? "Premio único"
        : "1° Lugar"
].join("\n");

premio.font = {
    bold: true,
    size: 22,
    color: { argb: "FFFFFFFF" }
};

premio.alignment = {
    horizontal: "center",
    vertical: "middle",
    wrapText: true
};

premio.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: {
        argb: "FF4F81BD"
    }
};


// ALTURA
sheet.getRow(5).height = 40;
sheet.getRow(6).height = 40;
sheet.getRow(7).height = 40;


// LOGO A LA IZQUIERDA
const logo = workbook.addImage({
    filename: "./public/logo2.png",
    extension: "png"
});

sheet.addImage(logo, {
    tl: { col: 0.2, row: 4.1 },
    br: { col: 2.2, row: 7.0 }
});

// Separación antes de la tabla
sheet.addRow([]);
sheet.addRow([]);




    // =========================================
// ENCABEZADOS
// =========================================

// =========================================
// CABECERA DE 3 FILAS (COMO TU PLANTILLA)
// =========================================

const filaLocal = ["Jugador"];
const filaFecha = [""];
const filaResultado = [""];
const filaVisitante = [""];

partidos.forEach(p => {

    filaLocal.push(p.local);

    // 📅 FECHA Y HORA DEL PARTIDO
    filaFecha.push(
        p.fecha
            ? moment
                .tz(p.fecha, "YYYY-MM-DD HH:mm:ss", "America/Mexico_City")
                .format("DD/MM/YYYY HH:mm")
            : "—"
    );

    filaResultado.push(
        (p.goles_local != null && p.goles_visitante != null)
            ? `${p.goles_local}-${p.goles_visitante}`
            : "⏳"
    );

    filaVisitante.push(p.visitante);

});

filaLocal.push("Puntos");
filaResultado.push("");
filaVisitante.push("");

const rowFecha = sheet.insertRow(9, filaFecha);
const rowLocal = sheet.insertRow(10, filaLocal);
const rowResultado = sheet.insertRow(11, filaResultado);
const rowVisitante = sheet.insertRow(12, filaVisitante);

// Ancho columnas
sheet.getColumn(1).width = 22;

for (let i = 2; i < filaLocal.length; i++) {
    sheet.getColumn(i).width = 16;
}

sheet.getColumn(filaLocal.length).width = 10;
// =========================================
// ESTILO CABECERA
// =========================================

[rowLocal, rowFecha, rowResultado, rowVisitante].forEach(row => {

    row.height = 22;

    row.eachCell((cell) => {

        cell.font = {
            bold: true,
            color: { argb: "FFFFFFFF" },
            name: "Arial",
            size: 10
        };

        cell.alignment = {
            horizontal: "center",
            vertical: "middle",
            wrapText: true
        };

        cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: {
                argb: "FF1A1A1A"
            }
        };

        cell.border = {
            top: { style: "thin" },
            bottom: { style: "thin" },
            left: { style: "thin" },
            right: { style: "thin" }
        };

    });

});

// 📅 FECHA Y HORA EN AMARILLO
rowFecha.eachCell((cell) => {

    cell.font = {
        bold: true,
        color: { argb: "FFFFFF00" },
        name: "Arial",
        size: 10
    };

    cell.alignment = {
        horizontal: "center",
        vertical: "middle",
        wrapText: true
    };

});

// Resultado oficial en amarillo
rowResultado.eachCell((cell, colNumber) => {

    if (colNumber === 1 || colNumber === filaResultado.length)
        return;

    cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: {
            argb: "FFFFEB3B"
        }
    };

    cell.font = {
        bold: true,
        color: {
            argb: "FF000000"
        },
        size: 16
    };

});


// Jugador (azul)
// Jugador (azul)
for (let i = 9; i <= 11; i++) {

    const c = sheet.getCell(`A${i}`);

    c.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: {
            argb: "FF2F5597"
        }
    };

    c.font = {
        bold: true,
        color: { argb: "FFFFFFFF" },
        size: 11
    };

    c.alignment = {
        horizontal: "center",
        vertical: "middle"
    };

}

// Puntos (verde)
// Puntos (verde)
const ultimaColumna = sheet.columnCount;

for (let i = 9; i <= 11; i++) {

    const c = sheet.getRow(i).getCell(ultimaColumna);

    c.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: {
            argb: "FF70AD47"
        }
    };

    c.font = {
        bold: true,
        color: { argb: "FFFFFFFF" },
        size: 11
    };

    c.alignment = {
        horizontal: "center",
        vertical: "middle"
    };

}
    // 🔥 FILAS
    tabla.forEach(u => {

      const fila = [u.nombre, ...u.picks, u.puntos];
      const row = sheet.addRow(fila);

      row.eachCell(cell => {

    cell.border = {
        top: { style: "thin", color: { argb: "FF000000" } },
        bottom: { style: "thin", color: { argb: "FF000000" } },
        left: { style: "thin", color: { argb: "FF000000" } },
        right: { style: "thin", color: { argb: "FF000000" } }
    };

});
      
      const maxPuntos = tabla[0].puntos;

if (u.puntos === maxPuntos) {

    row.getCell(row.cellCount).fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: {
            argb: "FFFFD700"
        }
    };

    row.getCell(row.cellCount).font = {
        bold: true,
        color: {
            argb: "FF000000"
        }
    };

}

      row.getCell(1).alignment = {
    horizontal: "left",
    vertical: "middle"
};

row.getCell(1).font = {
    bold: false,
    size: 16
};

// Tamaño de la columna Puntos
const puntosCell = row.getCell(row.cellCount);

puntosCell.font = {
    name: "Arial",
    bold: true,
    size: 14,
    color: { argb: "FF000000" }
};



      row.height = 24;

      row.eachCell(cell => {

    cell.alignment = {
        horizontal: "center",
        vertical: "middle",
        wrapText: true
    };

});


      u.detalles.forEach((d, i) => {

        const cell = row.getCell(i + 2);

        let color = {
          verde: "FF22C55E",
          amarillo: "FFEAB308",
          rojo: "FFEF4444",
          gris: "FF9CA3AF"
        }[d] || "FFFFFFFF";

        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: color }
        };

        cell.font = {
    name: "Arial",
    bold: true,
    size: 14,
    color: { argb: "FF000000" }
};
      });

    });

    // =========================================
// BORDE EXTERIOR DE LA TABLA
// =========================================


    const primeraFilaTabla = 9;
const ultimaFilaTabla = sheet.rowCount;

for (let fila = primeraFilaTabla; fila <= ultimaFilaTabla; fila++) {

    const izquierda = sheet.getRow(fila).getCell(1);

    izquierda.border = {
        ...izquierda.border,
        left: { style: "medium", color: { argb: "FF000000" } }
    };

    const derecha = sheet.getRow(fila).getCell(sheet.columnCount);

    derecha.border = {
        ...derecha.border,
        right: { style: "medium", color: { argb: "FF000000" } }
    };

}

for (let col = 1; col <= sheet.columnCount; col++) {

    const arriba = sheet.getRow(primeraFilaTabla).getCell(col);

    arriba.border = {
        ...arriba.border,
        top: { style: "medium", color: { argb: "FF000000" } }
    };

    const abajo = sheet.getRow(ultimaFilaTabla).getCell(col);

    abajo.border = {
        ...abajo.border,
        bottom: { style: "medium", color: { argb: "FF000000" } }
    };

}

    // 🔥 HEADERS HTTP (ANTES de enviar)
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );

    res.setHeader(
      'Content-Disposition',
      `attachment; filename=quiniela-semana-${jornada}.xlsx`
    );

    // 🔥 CLAVE: usar buffer (NO stream directo)
    const buffer = await workbook.xlsx.writeBuffer();

    res.send(buffer);

  } catch (err) {
    console.error(err);
    res.status(500).send("Error al generar Excel");
  }
});


app.post('/admin/login', (req, res, next) => {
  const user = String(req.body?.user ?? '').trim();
  const password = String(req.body?.password ?? '');

  if (
    !process.env.ADMIN_USER ||
    !process.env.ADMIN_PASSWORD ||
    user !== process.env.ADMIN_USER ||
    password !== process.env.ADMIN_PASSWORD
  ) {
    return res.status(401).json({
      ok: false,
      error: 'Credenciales incorrectas'
    });
  }

  req.session.regenerate(err => {
    if (err) return next(err);

    req.session.esAdmin = true;

    req.session.save(err => {
      if (err) return next(err);

      res.json({ ok: true });
    });
  });
});

app.post('/admin/logout', verificarAdmin, (req, res, next) => {
  req.session.destroy(err => {
    if (err) return next(err);

    res.clearCookie('inge.sid');
    res.json({ ok: true });
  });
});



function verificarAdmin(req, res, next) {
  if (req.session?.esAdmin === true) {
    return next();
  }

  return res.status(401).json({
    ok: false,
    error: 'Sesión administrativa requerida'
  });
}


// ==========================================
// CONFIGURACIÓN DEL ANUNCIO PÚBLICO
// ==========================================

async function prepararAnuncioPublico() {

    await pool.query(`

        CREATE TABLE IF NOT EXISTS configuracion_anuncio (

            id INTEGER PRIMARY KEY CHECK (id = 1),

            activo BOOLEAN NOT NULL DEFAULT FALSE,

            tema TEXT NOT NULL DEFAULT 'fiestas'
                CHECK (tema IN ('fiestas', 'general')),

            titulo TEXT NOT NULL,

            mensaje TEXT NOT NULL,

            etiqueta TEXT NOT NULL DEFAULT '',

            destacado TEXT NOT NULL DEFAULT '',

            actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()

        )

    `);


    await pool.query(`

        INSERT INTO configuracion_anuncio (

            id,
            activo,
            tema,
            titulo,
            mensaje,
            etiqueta,
            destacado

        )

        VALUES (
            1,
            FALSE,
            'fiestas',
            $1,
            $2,
            $3,
            $4
        )

        ON CONFLICT (id) DO NOTHING

    `, [

        '¡Felices Fiestas!',

        'Gracias por acompañarnos durante esta gran temporada. Les deseamos una Feliz Navidad y un próspero Año Nuevo.',

        'REANUDAMOS ACTIVIDADES EL',

        '4 DE ENERO DE 2027'

    ]);

}


// ==========================================
// CONSULTAR CONFIGURACIÓN
// ==========================================

async function obtenerAnuncioPublico() {

    const { rows } = await pool.query(`

        SELECT
            activo,
            tema,
            titulo,
            mensaje,
            etiqueta,
            destacado

        FROM configuracion_anuncio

        WHERE id = 1

    `);

    if (!rows[0]) {

        throw new Error(
            'No existe la configuración del anuncio.'
        );

    }

    return rows[0];

}


// ==========================================
// CONSULTA PÚBLICA
// ==========================================

app.get('/anuncio/estado', async (req, res) => {

    res.set('Cache-Control', 'no-store');

    try {

        const anuncio = await obtenerAnuncioPublico();

        return res.json(

            anuncio.activo

                ? anuncio

                : { activo: false }

        );

    } catch (error) {

        console.error(
            'Error consultando anuncio:',
            error
        );

        return res.status(503).json({
            error: 'No se pudo consultar el anuncio.'
        });

    }

});


// ==========================================
// ADMIN - CONSULTAR ANUNCIO
// ==========================================

app.get(
    '/admin/anuncio-config',
    verificarAdmin,
    async (req, res) => {

        res.set('Cache-Control', 'no-store');

        try {

            return res.json(
                await obtenerAnuncioPublico()
            );

        } catch (error) {

            console.error(
                'Error cargando configuración:',
                error
            );

            return res.status(500).json({
                error: 'No se pudo cargar la configuración.'
            });

        }

    }
);


// ==========================================
// ADMIN - GUARDAR ANUNCIO
// ==========================================

app.post(
    '/admin/anuncio-config',
    verificarAdmin,
    async (req, res) => {

        res.set('Cache-Control', 'no-store');

        const {
            activo,
            tema,
            titulo,
            mensaje,
            etiqueta,
            destacado

        } = req.body || {};


        if (

            typeof activo !== 'boolean' ||

            !['fiestas', 'general'].includes(tema) ||

            typeof titulo !== 'string' ||
            !titulo.trim() ||
            titulo.length > 100 ||

            typeof mensaje !== 'string' ||
            !mensaje.trim() ||
            mensaje.length > 1200 ||

            typeof etiqueta !== 'string' ||
            etiqueta.length > 80 ||

            typeof destacado !== 'string' ||
            destacado.length > 120

        ) {

            return res.status(400).json({
                error: 'Revisa los campos del anuncio.'
            });

        }


        try {

            const { rows } = await pool.query(`

                UPDATE configuracion_anuncio

                SET
                    activo = $1,
                    tema = $2,
                    titulo = $3,
                    mensaje = $4,
                    etiqueta = $5,
                    destacado = $6,
                    actualizado_en = NOW()

                WHERE id = 1

                RETURNING
                    activo,
                    tema,
                    titulo,
                    mensaje,
                    etiqueta,
                    destacado

            `, [

                activo,
                tema,
                titulo.trim(),
                mensaje.trim(),
                etiqueta.trim(),
                destacado.trim()

            ]);


            if (!rows[0]) {

                throw new Error(
                    'Configuración no encontrada.'
                );

            }

            return res.json(rows[0]);


        } catch (error) {

            console.error(
                'Error guardando anuncio:',
                error
            );

            return res.status(500).json({
                error: 'No se pudo guardar el anuncio.'
            });

        }

    }
);


app.get('/jornada-actual', async (req, res) => {
  try {
    const result = await pool.query(`
  SELECT DISTINCT jornada
  FROM partidos
  ORDER BY jornada DESC
  LIMIT 1
`);

    if (result.rows.length === 0) {
      return res.json({ jornada: 1 });
    }

    res.json({ jornada: result.rows[0].jornada });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error obteniendo jornada" });
  }
});

app.get('/salon-fama', async (req, res) => {

  try {

    const resultado = await pool.query(`
      SELECT
        nombre,
        COUNT(*) AS titulos
      FROM campeones
      GROUP BY nombre
      ORDER BY titulos DESC, nombre ASC
    `);

    res.json(resultado.rows);

  } catch (err) {

    console.error(err);
    res.status(500).json({
      error: err.message
    });

  }

});

app.get('/estadisticas', async (req, res) => {
  try {

    const usuarios = await pool.query(`
      SELECT COUNT(*) total
      FROM users
    `);

   // ==========================================
// QUINIELAS Y PRONÓSTICOS
// ==========================================

const quinielas = await pool.query(`
    SELECT

        COUNT(DISTINCT (jornada, envio_id))
        FILTER (
            WHERE jornada > 0
            AND envio_id IS NOT NULL
            AND TRIM(envio_id) <> ''
        ) AS total,

        COUNT(*) AS pronosticos,

        COUNT(*) FILTER (
            WHERE jornada IS NULL
            OR jornada <= 0
            OR envio_id IS NULL
            OR TRIM(envio_id) = ''
        ) AS pronosticos_sin_identificador

    FROM predicciones
`);

// ==========================================
// SEMANAS Y PARTIDOS PROGRAMADOS
// ==========================================

const jornadas = await pool.query(`
    SELECT

        COUNT(DISTINCT jornada) AS semanas,

        COUNT(*) AS partidos

    FROM partidos

    WHERE jornada > 0
`); 

    const campeones = await pool.query(`
      SELECT COUNT(*) total
      FROM campeones
    `);

    const record = await pool.query(`
      SELECT nombre, puntos
      FROM campeones
      ORDER BY puntos DESC
      LIMIT 1
    `);

    const ultimoCampeon = await pool.query(`
  SELECT nombre
  FROM campeones
  ORDER BY jornada DESC
  LIMIT 1
`);

const reyQuiniela = await pool.query(`
  SELECT nombre, COUNT(*) titulos
  FROM campeones
  GROUP BY nombre
  ORDER BY titulos DESC
  LIMIT 1
`);

const mejorRacha = await pool.query(`
  SELECT nombre, COUNT(*) racha
  FROM campeones
  GROUP BY nombre
  ORDER BY racha DESC
  LIMIT 1
`);

res.json({

  usuarios: Number(usuarios.rows[0].total),

  quinielas: Number(quinielas.rows[0].total),

  campeones: Number(campeones.rows[0].total),

  semanas: Number(jornadas.rows[0].semanas),

  partidos: Number(jornadas.rows[0].partidos),

  pronosticos: Number(quinielas.rows[0].pronosticos),

  pronosticosSinIdentificador:
    Number(quinielas.rows[0].pronosticos_sin_identificador),


  recordNombre: record.rows[0]?.nombre || "-",
  recordPuntos: record.rows[0]?.puntos || 0,

  ultimoCampeon:
    ultimoCampeon.rows[0]?.nombre || "-",

  reyQuiniela:
    reyQuiniela.rows[0]?.nombre || "-",

  titulos:
    reyQuiniela.rows[0]?.titulos || 0,

  rachaNombre:
    mejorRacha.rows[0]?.nombre || "-",

  racha:
    mejorRacha.rows[0]?.racha || 0
});


  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// 📲 Usuarios que aún no han enviado su quiniela

app.get('/recordatorios', verificarAdmin, async (req, res) => {

    const jornada = Number(req.query.jornada);

    if (
        !Number.isInteger(jornada) ||
        jornada <= 0 ||
        jornada > 2147483647
    ) {
        return res.status(400).json({
            error: 'Jornada inválida.'
        });
    }

    try {

        const resultado = await pool.query(

            consultaRecordatoriosSQL() + `
                SELECT *
                FROM elegibles
                ORDER BY nombre, id
            `,

            [jornada]
        );

        res.set('Cache-Control', 'no-store');

        return res.json(resultado.rows);

    } catch (error) {

        console.error(
            'Error consultando recordatorios:',
            error
        );

        return res.status(500).json({
            error: 'No se pudieron consultar los recordatorios.'
        });
    }
});


app.post('/recordatorios/reiniciar', verificarAdmin, async (req, res) => {
  try {

    await pool.query(`
     UPDATE users
    SET recordatorio_enviado = FALSE,
    fecha_recordatorio = NULL
    `);

    res.json({
      ok: true
    });

  } catch (err) {

    console.error(err);

    res.status(500).json({
      error: 'No se pudieron reiniciar'
    });

  }

});

// =========================================
// OBTENER JORNADAS DISPONIBLES
// =========================================

app.get("/admin/jornadas", async (req, res) => {

    try {

        const resultado = await pool.query(`
            SELECT DISTINCT jornada
            FROM predicciones
            ORDER BY jornada DESC
        `);

        res.json({
            ok: true,
            jornadas: resultado.rows.map(r => r.jornada)
        });

    } catch (err) {

        console.error(err);

        res.status(500).json({
            ok: false,
            error: "Error obteniendo jornadas"
        });

    }

});

// =========================================
// CAMBIAR ESTADO DE PAGO
// =========================================


app.post("/admin/cambiar-estado", async (req, res) => {

    const { envio_id } = req.body || {};

    if (typeof envio_id !== "string" || !envio_id.trim()) {
        return res.status(400).json({
            ok: false,
            error: "envio_id válido requerido"
        });
    }

    let client;

    try {

        client = await pool.connect();

        await client.query("BEGIN");

    
        // Buscar si la quiniela pertenece a una compra.
        const compra = await client.query(`
            SELECT compra_id
            FROM compras_quinielas_envios
            WHERE envio_id = $1
            LIMIT 1
        `, [envio_id]);

        let envios = [envio_id];
        let compraId = null;

        if (compra.rows.length > 0) {

            compraId = compra.rows[0].compra_id;

            const relacionados = await client.query(`
                SELECT envio_id
                FROM compras_quinielas_envios
                WHERE compra_id = $1
            `, [compraId]);

            envios = relacionados.rows.map(
                fila => fila.envio_id
            );

        }

        // Obtener el estado de todas las quinielas.
        const actual = await client.query(`
            SELECT estado_pago
            FROM predicciones
            WHERE envio_id = ANY($1)
        `, [envios]);

        if (actual.rows.length === 0) {

            await client.query("ROLLBACK");

            return res.status(404).json({
                ok: false,
                error: "Quiniela no encontrada"
            });

        }

        // Si todas están pagadas, pasar a pendiente.
        // En cualquier otro caso, marcar toda la compra pagada.
        const todasPagadas = actual.rows.every(
            fila =>
                String(fila.estado_pago || "")
                    .trim()
                    .toLowerCase() === "pagado"
        );

        const nuevoEstado = todasPagadas
            ? "Pendiente"
            : "Pagado";

        
        await client.query(`
    UPDATE predicciones
    SET estado_pago = $1,
        fecha_pago = CASE
            WHEN $1 = 'Pagado'
                THEN COALESCE(fecha_pago, NOW())
            ELSE NULL
        END
    WHERE envio_id = ANY($2)
`, [nuevoEstado, envios]);


        await client.query("COMMIT");

        res.json({
            ok: true,
            estado: nuevoEstado,
            compra_id: compraId,
            quinielas_actualizadas: envios.length
        });

   
    } catch (err) {

        if (client) {
            try {
                await client.query("ROLLBACK");
            } catch (rollbackError) {
                console.error(
                    "Error al revertir el cambio de pago:",
                    rollbackError
                );
            }
        }

        console.error(err);


        res.status(500).json({
            ok: false,
            error: "Error al cambiar estado"
        });

  
} finally {

    if (client) {
        client.release();
    }

}


});



// ==========================================
// 🚀 INICIO SEGURO DEL SERVIDOR
// ==========================================

const PORT = process.env.PORT || 10000;

async function iniciarServidor() {

  try {

    console.log("⏳ Inicializando base de datos...");

    await prepararComprasAdmin();
    await initDB();
    await prepararAnuncioPublico();
    await prepararControlCierreJornadas();

    app.listen(PORT, () => {
      console.log(`🔥 SERVIDOR PRO corriendo en ${PORT}`);
    });

  } catch (error) {

    console.error("❌ ERROR AL INICIAR EL SERVIDOR:", error);

    process.exit(1);

  }

}

iniciarServidor();
