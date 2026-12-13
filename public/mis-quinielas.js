
/* ==========================================
   🏆 MIS QUINIELAS - QUINIELAS EL INGE
========================================== */

"use strict";

let tipoConsulta = "telefono";
let semanasDisponibles = [];
let jornadaActual = null;
let totalHistorial = 0;
let consultando = false;

const $ = id => document.getElementById(id);

const btnTelefono = $("btnTelefono");
const btnFolio = $("btnFolio");
const valorConsulta = $("valorConsulta");
const btnConsultar = $("btnConsultar");
const selectorSemana = $("selectorSemana");

/* ==========================================
   CAMBIAR TIPO DE CONSULTA
========================================== */

function cambiarTipoConsulta(tipo) {

    if (consultando) return;

    tipoConsulta = tipo;

    const esTelefono = tipo === "telefono";

    btnTelefono.classList.toggle("activa", esTelefono);
    btnFolio.classList.toggle("activa", !esTelefono);

    btnTelefono.setAttribute("aria-pressed", String(esTelefono));
    btnFolio.setAttribute("aria-pressed", String(!esTelefono));

    valorConsulta.value = "";

    $("labelConsulta").textContent = esTelefono
        ? "Número de WhatsApp"
        : "Folio de participación";

    valorConsulta.placeholder = esTelefono
        ? "Ingresa tus 10 dígitos"
        : "ING-31-XXXXXXXXXXXXXXXXXXXX";

    valorConsulta.inputMode = esTelefono
        ? "numeric"
        : "text";

    valorConsulta.maxLength = esTelefono ? 10 : 100;

    $("textoAyuda").textContent = esTelefono
        ? "Utiliza el número de WhatsApp con el que registraste tus quinielas."
        : "Ingresa el folio único que recibiste al registrar tu quiniela.";

    limpiarResultados();

    valorConsulta.focus();
}

btnTelefono.addEventListener("click", () => {
    cambiarTipoConsulta("telefono");
});

btnFolio.addEventListener("click", () => {
    cambiarTipoConsulta("folio");
});

/* ==========================================
   VALIDAR CAMPO DE CONSULTA
========================================== */

valorConsulta.addEventListener("input", () => {

    if (tipoConsulta === "telefono") {

        valorConsulta.value = valorConsulta.value
            .replace(/\D/g, "")
            .slice(0, 10);

    } else {

        valorConsulta.value = valorConsulta.value
            .toUpperCase()
            .replace(/\s/g, "");

    }

});

/* ==========================================
   LIMPIAR RESULTADOS
========================================== */

function limpiarResultados() {

    semanasDisponibles = [];
    totalHistorial = 0;

    $("panelResultados").hidden = true;
    $("panelSinResultados").hidden = true;
    $("mensajeConsulta").hidden = true;
    $("leyendaResultados").hidden = true;

    $("listaQuinielas").replaceChildren();
    selectorSemana.replaceChildren();

}

/* ==========================================
   MOSTRAR MENSAJES
========================================== */

function mostrarMensaje(mensaje, tipo = "error") {

    const elemento = $("mensajeConsulta");

    elemento.textContent = mensaje;
    elemento.className = `mensaje-consulta ${tipo}`;
    elemento.hidden = false;

}

/* ==========================================
   OBTENER SEMANA ACTUAL
========================================== */

async function obtenerJornadaActual() {

    try {

        const respuesta = await fetch("/jornada-actual", {
            cache: "no-store"
        });

        if (!respuesta.ok) {
            throw new Error("No se obtuvo la jornada actual");
        }

        const datos = await respuesta.json();

        const jornada = Number(datos.jornada);

        return Number.isSafeInteger(jornada) && jornada > 0
            ? jornada
            : null;

    } catch (error) {

        console.error("Error obteniendo jornada actual:", error);

        return null;

    }

}

/* ==========================================
   ANIMACIÓN DE CARGA
========================================== */

function establecerCarga(activa) {

    consultando = activa;

    btnConsultar.disabled = activa;
    btnTelefono.disabled = activa;
    btnFolio.disabled = activa;
    valorConsulta.disabled = activa;

    $("panelCarga").hidden = !activa;

    ponerIcono(
    btnConsultar,
    activa ? "loader-circle" : "search",
    activa ? "Consultando..." : "Consultar mis quinielas"
);

actualizarIconos();

}

/* ==========================================
   CONSULTAR MIS QUINIELAS
========================================== */

$("formConsulta").addEventListener("submit", async evento => {

    evento.preventDefault();

    if (consultando) return;

    const valor = valorConsulta.value.trim().toUpperCase();

    limpiarResultados();

    if (
        tipoConsulta === "telefono" &&
        !/^\d{10}$/.test(valor)
    ) {

        mostrarMensaje("Ingresa un número de WhatsApp de 10 dígitos.");

        return;

    }

    if (
        tipoConsulta === "folio" &&
        !/^ING-\d+-(?:[A-F0-9]{12}|[A-F0-9]{20})$/.test(valor)
    ) {

        mostrarMensaje("Ingresa un folio de participación válido.");

        return;

    }

    establecerCarga(true);

    try {

        const [respuesta, semanaActual] = await Promise.all([

            fetch("/consultar-mis-quinielas", {

                method: "POST",

                headers: {
                    "Content-Type": "application/json"
                },

                cache: "no-store",

                body: JSON.stringify({
                    tipo: tipoConsulta,
                    valor: valor
                })

            }),

            obtenerJornadaActual()

        ]);

        const datos = await respuesta.json();

        if (!respuesta.ok || !datos.ok) {

            throw new Error(
                datos.error || "No fue posible realizar la consulta."
            );

        }

        jornadaActual = semanaActual;

        if (!Array.isArray(datos.semanas)) {

            throw new Error("La respuesta del servidor no es válida.");

        }

        semanasDisponibles = datos.semanas.sort(
            (a, b) => Number(b.jornada) - Number(a.jornada)
        );

        totalHistorial = Number(datos.total) || 0;

        if (semanasDisponibles.length === 0) {

            $("panelSinResultados").hidden = false;

            return;

        }

        prepararSelectorSemanas();

        $("panelResultados").hidden = false;

        $("panelResultados").scrollIntoView({
            behavior: "smooth",
            block: "start"
        });

    } catch (error) {

        console.error("Error consultando quinielas:", error);

        mostrarMensaje(
            error.message || "No fue posible realizar la consulta."
        );

    } finally {

        establecerCarga(false);

    }

});

/* ==========================================
   PREPARAR SELECTOR DE SEMANAS
========================================== */

function prepararSelectorSemanas() {

    selectorSemana.replaceChildren();

    const semanaMasReciente = Number(
        semanasDisponibles[0].jornada
    );

    const existeSemanaActual = semanasDisponibles.some(
        semana => Number(semana.jornada) === jornadaActual
    );

    for (const semana of semanasDisponibles) {

        const opcion = document.createElement("option");

        opcion.value = String(semana.jornada);

        let texto = `Semana ${semana.jornada}`;

        if (Number(semana.jornada) === jornadaActual) {

            texto += " — Semana actual";

        } else if (
            Number(semana.jornada) === semanaMasReciente
        ) {

            texto += " — Más reciente";

        }

        opcion.textContent = texto;

        selectorSemana.appendChild(opcion);

    }

    const semanaSeleccionada = existeSemanaActual
        ? jornadaActual
        : semanaMasReciente;

    selectorSemana.value = String(semanaSeleccionada);

    selectorSemana.disabled = semanasDisponibles.length === 1;

    mostrarSemana(semanaSeleccionada);

}

/* ==========================================
   CAMBIAR SEMANA
========================================== */

selectorSemana.addEventListener("change", () => {

    mostrarSemana(Number(selectorSemana.value));

});

/* ==========================================
   MOSTRAR QUINIELAS DE UNA SEMANA
========================================== */

function mostrarSemana(jornada) {

    const semana = semanasDisponibles.find(
        elemento => Number(elemento.jornada) === Number(jornada)
    );

    if (!semana) return;

    $("totalSemana").textContent = semana.total;
    $("totalHistorial").textContent = totalHistorial;

    const tituloHistorial = $("totalHistorial")
        .parentElement.querySelector(".titulo-resumen");

    tituloHistorial.textContent = tipoConsulta === "folio"
        ? "Quinielas encontradas"
        : "Historial total";

    if (tipoConsulta === "folio") {

        ponerIcono(
            $("mensajeSemana"),
            "ticket",
            "Participación encontrada mediante folio."
        );

    } else if (Number(jornada) === jornadaActual) {

        ponerIcono(
            $("mensajeSemana"),
            "calendar-days",
            "Estás consultando la semana en curso."
        );

    } else if (
        Number(jornada) === Number(semanasDisponibles[0].jornada)
    ) {

        ponerIcono(
            $("mensajeSemana"),
            "calendar-days",
            "Estás consultando tu participación más reciente."
        );

    } else {

        ponerIcono(
            $("mensajeSemana"),
            "folder",
            "Estás consultando una semana anterior."
        );

    }

    $("leyendaResultados").hidden = !semana.quinielas.some(
        quiniela => quiniela.pronosticos_visibles
    );

    const lista = $("listaQuinielas");

    lista.replaceChildren();

    for (const quiniela of semana.quinielas) {

        lista.appendChild(
            crearTarjetaQuiniela(quiniela, jornada)
        );

    }

    actualizarIconos();

}

/* ==========================================
   ICONOS PROFESIONALES
   ========================================== */

function actualizarIconos() {

    if (window.lucide) lucide.createIcons();

}

function ponerIcono(elemento, nombre, texto = "") {

    const icono = document.createElement("i");

    icono.setAttribute("data-lucide", nombre);
    icono.setAttribute("aria-hidden", "true");

    elemento.replaceChildren(icono);

    if (texto !== "") {

        elemento.appendChild(
            document.createTextNode(" " + texto)
        );

    }

}

/* ==========================================
   CREAR ELEMENTOS SEGUROS
   ========================================== */

function crearElemento(etiqueta, clase, texto) {

    const elemento = document.createElement(etiqueta);

    if (clase) elemento.className = clase;

    if (texto !== undefined) {
        elemento.textContent = texto;
    }

    return elemento;

}

function crearConIcono(etiqueta, clase, icono, texto) {

    const elemento = crearElemento(etiqueta, clase);

    ponerIcono(elemento, icono, texto);

    return elemento;

}

/* ==========================================
   CREAR TARJETA DE QUINIELA
   ========================================== */

function crearTarjetaQuiniela(quiniela, jornada) {

    const tarjeta = crearElemento(
        "article",
        "tarjeta-quiniela"
    );

    const cabecera = crearElemento(
        "div",
        "cabecera-quiniela"
    );

    const titulo = crearConIcono(
        "div",
        "titulo-quiniela",
        "ticket",
        tipoConsulta === "folio"
            ? "Quiniela registrada"
            : `Quiniela #${quiniela.numero}`
    );

    const semana = crearElemento(
        "span",
        "semana-quiniela",
        `Semana ${jornada}`
    );

    cabecera.append(titulo, semana);

    const informacion = crearElemento(
        "div",
        "informacion-quiniela"
    );

    informacion.appendChild(

        crearConIcono(
            "p",
            "partidos-registrados",
            "goal",
            `${quiniela.partidos} partidos registrados`
        )

    );

    /* ESTADO DE PAGO */

    if (quiniela.estado_pago) {

        const pagado = quiniela.estado_pago === "Pagado";

        const estado = crearConIcono(
            "span",
            `estado-pago ${pagado ? "pagado" : "pendiente"}`,
            pagado ? "circle-check" : "clock",
            pagado ? "Pagado" : "Pago pendiente"
        );

        informacion.appendChild(estado);

    }

    /* FOLIO */

    if (quiniela.folio) {

        informacion.appendChild(

            crearConIcono(
                "p",
                "folio-quiniela",
                "hash",
                `Folio: ${quiniela.folio}`
            )

        );

    }

    /* BOTÓN VER PRONÓSTICOS */

    const boton = crearConIcono(
        "button",
        "btn-ver-quiniela",
        "chevron-down",
        "Ver pronósticos y resultados"
    );

    boton.type = "button";

    boton.setAttribute("aria-expanded", "false");

    const detalle = crearElemento(
        "div",
        "detalle-quiniela"
    );

    detalle.hidden = true;

    /* PROTECCIÓN ANTES DEL CIERRE */

    if (!quiniela.pronosticos_visibles) {

        boton.disabled = true;

        ponerIcono(
            boton,
            "lock",
            quiniela.cerrada
                ? "Pronósticos no disponibles"
                : "Pronósticos disponibles al cierre"
        );

        tarjeta.append(cabecera, informacion, boton);

        return tarjeta;

    }

    /* PUNTUACIÓN ACUMULADA */

    const puntuacion = crearElemento(
        "div",
        "puntuacion-quiniela"
    );

    puntuacion.append(

        crearConIcono(
            "span",
            "label-puntuacion",
            "trophy",
            "Puntuación acumulada"
        ),

        crearElemento(
            "span",
            "puntos-quiniela",
            `${quiniela.puntos ?? 0} pts`
        )

    );

    detalle.appendChild(puntuacion);

    /* RESUMEN DE ACIERTOS */

    const resumen = crearElemento(
        "div",
        "resumen-aciertos"
    );

    const aciertos = [

        ["exacto", "circle-check", "Exactos",
            quiniela.exactos ?? 0],

        ["tendencia", "target", "Tendencia",
            quiniela.tendencias ?? 0],

        ["incorrecto", "circle-x", "Incorrectos",
            quiniela.incorrectos ?? 0],

        ["pendiente", "clock", "Pendientes",
            quiniela.pendientes ?? 0]

    ];

    for (const [clase, icono, etiqueta, cantidad] of aciertos) {

        const item = crearElemento(
            "div",
            `acierto-resumen ${clase}`
        );

        item.append(

            crearConIcono(
                "span",
                "valor-acierto",
                icono,
                String(cantidad)
            ),

            crearElemento(
                "small",
                "",
                etiqueta
            )

        );

        resumen.appendChild(item);

    }

    detalle.appendChild(resumen);

    /* PARTIDOS Y RESULTADOS */

    for (const partido of quiniela.pronosticos || []) {

        const fila = crearElemento(
            "div",
            "partido-quiniela"
        );

        const local = crearEquipoQuiniela(
            partido.local,
            partido.logo_local
        );

        const visitante = crearEquipoQuiniela(
            partido.visitante,
            partido.logo_visitante
        );

        const marcadores = crearElemento(
            "div",
            "marcadores-quiniela"
        );

        const estadosValidos = [
            "exacto",
            "tendencia",
            "incorrecto",
            "pendiente"
        ];

        const estado = estadosValidos.includes(partido.estado)
            ? partido.estado
            : "pendiente";

        const pronostico = crearElemento(
            "div",
            `marcador-pronosticado ${estado}`,
            `${partido.pronostico_local} - ${partido.pronostico_visitante}`
        );

        const tieneResultado =
            partido.resultado_local != null &&
            partido.resultado_visitante != null;

        const resultado = tieneResultado

            ? crearElemento(
                "div",
                "marcador-real",
                `Real: ${partido.resultado_local} - ${partido.resultado_visitante}`
            )

            : crearConIcono(
                "div",
                "marcador-real",
                "clock",
                "Sin resultado"
            );

        const puntosPartido = crearElemento(
            "div",
            "marcador-real",
            tieneResultado
                ? `+${partido.puntos ?? 0} pts`
                : "Pendiente"
        );

        marcadores.append(
            pronostico,
            resultado,
            puntosPartido
        );

        fila.append(
            local,
            marcadores,
            visitante
        );

        detalle.appendChild(fila);

    }

    /* ABRIR Y CERRAR DETALLES */

    boton.addEventListener("click", () => {

        detalle.hidden = !detalle.hidden;

        boton.setAttribute(
            "aria-expanded",
            String(!detalle.hidden)
        );

        ponerIcono(
            boton,
            detalle.hidden ? "chevron-down" : "chevron-up",
            detalle.hidden
                ? "Ver pronósticos y resultados"
                : "Ocultar pronósticos y resultados"
        );

        actualizarIconos();

    });

    tarjeta.append(
        cabecera,
        informacion,
        boton,
        detalle
    );

    return tarjeta;

}

/* ==========================================
   ESCUDOS DE LOS EQUIPOS
   ========================================== */

function crearEquipoQuiniela(nombre, logo) {

    const equipo = crearElemento(
        "div",
        "equipo-quiniela"
    );

    if (logo) {

        try {

            const url = new URL(
                logo,
                window.location.origin
            );

            if (
                url.protocol === "https:" ||
                url.origin === window.location.origin
            ) {

                const imagen = document.createElement("img");

                imagen.src = url.href;
                imagen.alt = `Escudo de ${nombre}`;
                imagen.loading = "lazy";
                imagen.referrerPolicy = "no-referrer";

                imagen.addEventListener("error", () => {

                    imagen.replaceWith(

                        crearConIcono(
                            "span",
                            "escudo-fallback",
                            "shield"
                        )

                    );

                    actualizarIconos();

                }, { once: true });

                equipo.appendChild(imagen);

            }

        } catch {

            // Si la URL no es válida, se muestra solo el nombre.

        }

    }

    equipo.appendChild(

        crearElemento(
            "span",
            "nombre-equipo",
            nombre
        )

    );

    return equipo;

}

/* ==========================================
   REALIZAR OTRA CONSULTA
========================================== */

$("btnNuevaConsulta").addEventListener("click", () => {

    limpiarResultados();

    valorConsulta.value = "";
    valorConsulta.focus();

    window.scrollTo({
        top: 0,
        behavior: "smooth"
    });

});
