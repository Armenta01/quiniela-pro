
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

    btnConsultar.textContent = activa
        ? "Consultando..."
        : "🔍 Consultar mis quinielas";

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
        .parentElement
        .querySelector(".titulo-resumen");

    tituloHistorial.textContent = tipoConsulta === "folio"
        ? "Quinielas encontradas"
        : "Historial total";

    if (tipoConsulta === "folio") {

        $("mensajeSemana").textContent =
            "🎟️ Participación encontrada mediante folio.";

    } else if (Number(jornada) === jornadaActual) {

        $("mensajeSemana").textContent =
            "📅 Estás consultando la semana en curso.";

    } else if (
        Number(jornada) === Number(semanasDisponibles[0].jornada)
    ) {

        $("mensajeSemana").textContent =
            "📅 Estás consultando tu participación más reciente.";

    } else {

        $("mensajeSemana").textContent =
            "📂 Estás consultando una semana anterior.";

    }

    const lista = $("listaQuinielas");

    lista.replaceChildren();

    for (const quiniela of semana.quinielas) {

        lista.appendChild(
            crearTarjetaQuiniela(quiniela, jornada)
        );

    }

}

/* ==========================================
   CREAR ELEMENTOS DE FORMA SEGURA
========================================== */

function crearElemento(etiqueta, clase, texto) {

    const elemento = document.createElement(etiqueta);

    if (clase) {
        elemento.className = clase;
    }

    if (texto !== undefined) {
        elemento.textContent = texto;
    }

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

    const titulo = crearElemento(
        "div",
        "titulo-quiniela",
        tipoConsulta === "folio"
            ? "🎟️ Quiniela registrada"
            : `🎟️ Quiniela #${quiniela.numero}`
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

    const partidos = crearElemento(
        "p",
        "",
        `⚽ ${quiniela.partidos} partidos registrados`
    );

    informacion.appendChild(partidos);

    /* Estado de pago: disponible mediante folio */

    if (quiniela.estado_pago) {

        const pagado = quiniela.estado_pago === "Pagado";

        const estado = crearElemento(
            "span",
            `estado-pago ${pagado ? "pagado" : "pendiente"}`,
            pagado ? "✓ Pagado" : "⏳ Pago pendiente"
        );

        estado.style.marginTop = "10px";

        informacion.appendChild(estado);

    }

    /* Folio de participación */

    if (quiniela.folio) {

        informacion.appendChild(

            crearElemento(
                "p",
                "folio-quiniela",
                `Folio: ${quiniela.folio}`
            )

        );

    }

    /* Botón preparado para la siguiente etapa */

    const boton = crearElemento(
        "button",
        "btn-ver-quiniela",
        "Pronósticos y resultados — Próximamente"
    );

    boton.type = "button";
    boton.disabled = true;

    tarjeta.append(
        cabecera,
        informacion,
        boton
    );

    return tarjeta;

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
