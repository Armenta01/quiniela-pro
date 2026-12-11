const jornadaSelect = document.getElementById("jornadaSelect");
const tabla = document.getElementById("tablaQuinielas");
const buscador = document.getElementById("buscar");
let filtroCobranzaActual = "todos";
let fechaCierreCobranza = null;

const modal = document.getElementById("modalEstado");
const modalTitulo = document.getElementById("modalTitulo");
const modalMensaje = document.getElementById("modalMensaje");
const btnConfirmar = document.getElementById("btnConfirmar");
const btnCancelar = document.getElementById("btnCancelar");
let accionPendiente = null;
// ===============================
// CARGAR JORNADAS
// ===============================

async function cargarJornadas() {

    try {

        const resp = await fetch("/admin/jornadas");
        const data = await resp.json();

        jornadaSelect.innerHTML = "";

        data.jornadas.forEach(jornada => {

            const option = document.createElement("option");

            option.value = jornada;
            option.textContent = "Jornada " + jornada;

            jornadaSelect.appendChild(option);

        });

        // Seleccionar automáticamente la jornada más reciente
        if (data.jornadas.length > 0) {

            jornadaSelect.value = data.jornadas[0];

            cargarQuinielas(data.jornadas[0]);

        }

    } catch (error) {

        console.error(error);

    }

}

// ==========================================
// OBTENER CIERRE OFICIAL DE LA JORNADA
// ==========================================

async function obtenerCierreCobranza(jornada) {

    try {

        const resp = await fetch(
            `/limite?jornada=${encodeURIComponent(jornada)}`,
            { cache: "no-store" }
        );

        if (!resp.ok) {
            return null;
        }

        const data = await resp.json();

        if (!data.limite) {
            return null;
        }

        const fecha = new Date(data.limite);

        if (!Number.isFinite(fecha.getTime())) {
            return null;
        }

        return fecha.toISOString();

    } catch (error) {

        console.error(
            "Error al consultar el cierre:",
            error
        );

        return null;

    }

}

// ==========================================
// CALCULAR PRIORIDAD DE COBRANZA
// ==========================================

function obtenerPrioridadCobranza(fechaCierre) {

    const cierre = new Date(fechaCierre);

    if (
        !fechaCierre ||
        !Number.isFinite(cierre.getTime())
    ) {

        return {
            nivel: "sinCierre",
            etiqueta: "Pendiente",
            tiempo: "Sin fecha de cierre"
        };

    }

    const diferencia = cierre.getTime() - Date.now();

    const vencido = diferencia <= 0;

    const minutosTotales = vencido
        ? Math.floor(Math.abs(diferencia) / 60000)
        : Math.ceil(diferencia / 60000);

    const horasTotales = minutosTotales / 60;

    const dias = Math.floor(minutosTotales / 1440);
    const horas = Math.floor((minutosTotales % 1440) / 60);
    const minutos = minutosTotales % 60;

    let duracion;

    if (dias > 0) {

        duracion = `${dias} d`;

        if (horas > 0) {
            duracion += ` y ${horas} h`;
        }

    } else if (horas > 0) {

        duracion = `${horas} h`;

        if (minutos > 0) {
            duracion += ` y ${minutos} min`;
        }

    } else {

        duracion = `${minutos} min`;

    }

    // JORNADA CERRADA
    if (vencido) {

        return {
            nivel: "vencido",
            etiqueta: "Vencido",
            tiempo: minutosTotales === 0
                ? "Recién cerrado"
                : `${duracion} de atraso`
        };

    }

    const tiempo = `Falta: ${duracion}`;

    // ÚLTIMAS 2 HORAS
    if (diferencia <= 2 * 3600000) {

        return {
            nivel: "urgente",
            etiqueta: "Urgente",
            tiempo
        };

    }

    // ENTRE 2 Y 12 HORAS
    if (diferencia <= 12 * 3600000) {

        return {
            nivel: "atrasado",
            etiqueta: "Por cobrar",
            tiempo
        };

    }

    // ENTRE 12 Y 24 HORAS
    if (diferencia <= 24 * 3600000) {

        return {
            nivel: "normal",
            etiqueta: "Pendiente",
            tiempo
        };

    }

    // MÁS DE 24 HORAS
    return {
        nivel: "anticipado",
        etiqueta: "Pendiente",
        tiempo
    };

}
// ==========================================
// RECORDATORIO DE COBRANZA POR WHATSAPP
// ==========================================

function enviarRecordatorioCobranza(q, jornada) {

    let telefono = String(q.telefono || "")
        .replace(/\D/g, "");

    // Convertir números mexicanos a formato internacional.
    if (telefono.length === 10) {

        telefono = "52" + telefono;

    } else if (
        telefono.length === 13 &&
        telefono.startsWith("521")
    ) {

        telefono = "52" + telefono.slice(3);

    }

    if (
        telefono.length < 11 ||
        telefono.length > 15
    ) {

        alert("El número de WhatsApp no es válido.");
        return;

    }

    const cantidad = q.compra_id != null
        ? Number(q.cantidad_compra)
        : 1;

    const importe = q.compra_id != null
        ? Number(q.precio_final_compra)
        : 50;

    if (
        !Number.isFinite(importe) ||
        importe < 0 ||
        !Number.isInteger(cantidad) ||
        cantidad < 1
    ) {

        alert("No se pudo verificar el importe de la compra.");
        return;

    }

    const importeFormateado = importe.toLocaleString("es-MX", {
        minimumFractionDigits: 0,
        maximumFractionDigits: 2
    });

    const mensaje =
        `⚽ *QUINIELAS EL INGE*\n\n` +
        `¡Hola, ${q.nombre}! 👋\n\n` +
        `Te recordamos que tienes un pago pendiente ` +
        `correspondiente a tus quinielas.\n\n` +
        `📋 *Jornada:* ${jornada}\n` +
        `🎟️ *Quinielas:* ${cantidad}\n` +
        `💰 *Importe pendiente:* $${importeFormateado} MXN\n\n` +
        `*Si ya realizaste tu pago, puedes enviarnos* ` +
        `*tu comprobante para verificarlo*.\n\n` +
        `¡Muchas gracias por participar y mucha suerte! 🍀\n\n` +
        `🌐 https://quinielasinge.com`;

    const enlace =
        `https://wa.me/${telefono}?text=${encodeURIComponent(mensaje)}`;

    window.open(enlace, "_blank", "noopener,noreferrer");

}

// ==========================================
// APLICAR COLORES DEL SEMÁFORO
// ==========================================

function aplicarColorCobranza(fila, prioridad) {

    const etiqueta = fila.querySelector(".estado");
    const tiempo = fila.querySelector(".tiempoCobranza");

    fila.classList.remove(
        "filaAnticipada",
        "filaAtrasada",
        "filaUrgente",
        "filaVencida",
        "filaSinCierre"
    );

    if (etiqueta) {

        etiqueta.classList.remove(
            "estadoAnticipado",
            "estadoAtrasado",
            "estadoUrgente",
            "estadoVencido",
            "estadoSinCierre"
        );

        etiqueta.textContent = prioridad.etiqueta;

    }

    const colores = {

        anticipado: ["filaAnticipada", "estadoAnticipado"],

        atrasado: ["filaAtrasada", "estadoAtrasado"],

        urgente: ["filaUrgente", "estadoUrgente"],

        vencido: ["filaVencida", "estadoVencido"],

        sinCierre: ["filaSinCierre", "estadoSinCierre"]

    };

    const clases = colores[prioridad.nivel];

    if (clases) {

        fila.classList.add(clases[0]);

        etiqueta?.classList.add(clases[1]);

    }

    if (tiempo) {

        tiempo.textContent = prioridad.tiempo;

    }

}

// ==========================================
// RESUMEN GENERAL DE COBRANZA
// ==========================================

let datosResumenCobranza = [];
let jornadaResumenCobranza = null;

function actualizarResumenCobranza() {

    if (
        jornadaResumenCobranza === null ||
        String(jornadaResumenCobranza) !==
        String(jornadaSelect.value)
    ) return;

    const cantidades = {
        pagado: 0,
        anticipado: 0,
        normal: 0,
        atrasado: 0,
        urgente: 0,
        vencido: 0,
        sinCierre: 0
    };

    let totalCobrado = 0;
    let totalPendiente = 0;
    let comprasPorRevisar = 0;

    const compras = new Map();

    const prioridad = obtenerPrioridadCobranza(
        fechaCierreCobranza
    );

    const obtenerEstado = q =>
        String(q.estado_pago || "")
            .trim()
            .toLowerCase();

    datosResumenCobranza.forEach(q => {

        const estado = obtenerEstado(q);

        // Contabilizar registros según su estado.

        if (estado === "pagado") {

            cantidades.pagado++;

        } else {

            cantidades[prioridad.nivel]++;

        }

        // Quinielas anteriores sin compra vinculada.

        if (q.compra_id == null) {

            if (estado === "pagado") {

                totalCobrado += 50;

            } else {

                totalPendiente += 50;

            }

            return;

        }

        // Agrupar quinielas de una misma compra.

        const compraId = String(q.compra_id);

        if (!compras.has(compraId)) {

            compras.set(compraId, []);

        }

        compras.get(compraId).push(q);

    });

    // Contabilizar cada compra una sola vez.

    compras.forEach(quinielas => {

        const primera = quinielas[0];

        const importe = Number(
            primera.precio_final_compra
        );

        const cantidad = Number(
            primera.cantidad_compra
        );

        const compraValida =
            primera.precio_final_compra != null &&
            Number.isFinite(importe) &&
            importe >= 0 &&
            Number.isInteger(cantidad) &&
            cantidad > 0 &&
            quinielas.length === cantidad &&
            quinielas.every(q =>
                q.precio_final_compra != null &&
                Number(q.precio_final_compra) === importe &&
                Number(q.cantidad_compra) === cantidad
            );

        if (!compraValida) {

            comprasPorRevisar++;
            return;

        }

        const todosPagados = quinielas.every(
            q => obtenerEstado(q) === "pagado"
        );

        const todosPendientes = quinielas.every(
            q => obtenerEstado(q) === "pendiente"
        );

        if (todosPagados) {

            totalCobrado += importe;

        } else if (todosPendientes) {

            totalPendiente += importe;

        } else {

            comprasPorRevisar++;

        }

    });

    // Calcular avance de cobranza.

    const totalRegistros = datosResumenCobranza.length;

    const porcentaje = totalRegistros > 0
        ? (cantidades.pagado / totalRegistros) * 100
        : 0;

    const totalEsperado =
        totalCobrado + totalPendiente;

    // Formato de moneda mexicana.

    const formatoMoneda = importe =>
        "$" + importe.toLocaleString("es-MX", {
            minimumFractionDigits: 0,
            maximumFractionDigits: 2
        });

    // Actualizar información del resumen.

    document.getElementById(
        "resumenCobranzaSemana"
    ).textContent = `Semana ${jornadaResumenCobranza}`;

    document.getElementById(
        "cobranzaConfirmados"
    ).textContent = cantidades.pagado;

    document.getElementById(
        "cobranzaAnticipados"
    ).textContent = cantidades.anticipado;

    document.getElementById(
        "cobranzaPendientes"
    ).textContent = cantidades.normal;

    document.getElementById(
        "cobranzaPorCobrar"
    ).textContent = cantidades.atrasado;

    document.getElementById(
        "cobranzaUrgentes"
    ).textContent = cantidades.urgente;

    document.getElementById(
        "cobranzaVencidos"
    ).textContent = cantidades.vencido;

    document.getElementById(
        "cobranzaSinCierre"
    ).textContent = cantidades.sinCierre;

    document.getElementById(
        "filaCobranzaSinCierre"
    ).style.display =
        cantidades.sinCierre > 0 ? "flex" : "none";

    // Actualizar barra de progreso.

    document.getElementById(
        "porcentajeCobranza"
    ).textContent = `${porcentaje.toFixed(1)}%`;

    document.getElementById(
        "barraAvanceCobranza"
    ).style.width = `${porcentaje}%`;

    // Actualizar importes.

    document.getElementById(
        "importeCobrado"
    ).textContent = formatoMoneda(totalCobrado);

    document.getElementById(
        "importePendiente"
    ).textContent = formatoMoneda(totalPendiente);

    document.getElementById(
        "importeTotalEsperado"
    ).textContent =
        `${formatoMoneda(totalEsperado)} MXN`;

    // Advertir si existen compras inconsistentes.

    const nota = document.querySelector(
        "#resumenCobranza .notaResumenCobranza"
    );

    if (nota) {

        nota.textContent = comprasPorRevisar > 0

            ? `⚠️ Importes parciales: ${comprasPorRevisar} compra(s) requieren revisión y no se incluyen en los importes.`

            : "Resumen general de la semana seleccionada. Los importes consideran las promociones aplicadas.";

        nota.style.color = comprasPorRevisar > 0
            ? "#facc15"
            : "#94a3b8";

    }

}

// ===============================
// CARGAR QUINIELAS
// ===============================

async function cargarQuinielas(jornada){

    try{

        const [resp, cierre] = await Promise.all([

    fetch(`/admin/estado-quinielas?jornada=${jornada}`),

    obtenerCierreCobranza(jornada)

]);

if (!resp.ok) {
    throw new Error("No se pudieron cargar las quinielas.");
}

const data = await resp.json();

// Evitar mostrar información de otra jornada.
if (String(jornadaSelect.value) !== String(jornada)) {
    return;
}

fechaCierreCobranza = cierre;

// Actualizar resumen general de cobranza.
datosResumenCobranza = data.quinielas;
jornadaResumenCobranza = jornada;

actualizarResumenCobranza();

tabla.innerHTML = "";

        const total = data.quinielas.length;

const pagados = data.quinielas.filter(
    q => q.estado_pago.trim().toLowerCase() === "pagado"
).length;

const pendientes = total - pagados;


const costoQuiniela = 50;

// Evitar sumar varias veces una misma compra.
const comprasContabilizadas = new Set();
const recordatoriosMostrados = new Set();

let totalRecaudado = 0;

data.quinielas.forEach(q => {

    const estado = String(q.estado_pago || "")
        .trim()
        .toLowerCase();

    if (estado !== "pagado") return;

    if (q.compra_id != null) {

        const compraId = String(q.compra_id);

        if (comprasContabilizadas.has(compraId)) return;

        // Solo contar la compra completa cuando
        // todas sus quinielas estén pagadas.
        const quinielasCompra = data.quinielas.filter(
            item => String(item.compra_id) === compraId
        );

        const cantidadCompra = Number(q.cantidad_compra);

        const compraCompleta =
            quinielasCompra.length === cantidadCompra &&
            quinielasCompra.every(item =>
                String(item.estado_pago || "")
                    .trim()
                    .toLowerCase() === "pagado"
            );

        if (compraCompleta) {
            totalRecaudado += Number(q.precio_final_compra) || 0;
        }

        comprasContabilizadas.add(compraId);

    } else {

        // Quinielas anteriores sin compra vinculada.
        totalRecaudado += costoQuiniela;

    }

});

document.getElementById("totalParticipantes").textContent = total;

document.getElementById("totalPagados").textContent = pagados;

document.getElementById("totalPendientes").textContent = pendientes;

document.getElementById("totalRecaudado").textContent =
    "$" + totalRecaudado.toLocaleString("es-MX", {
        minimumFractionDigits: 0,
        maximumFractionDigits: 2
    });


        data.quinielas.forEach(q => {

            const fila = document.createElement("tr");
            
            fila.dataset.fechaCierre = fechaCierreCobranza || "";

            const fecha = new Date(q.fecha_envio);

            const estado = q.estado_pago.trim().toLowerCase();

      const prioridad = obtenerPrioridadCobranza(fechaCierreCobranza);

if (estado === "pagado") {

    fila.classList.add("filaPagado");

} else {

    fila.classList.add("filaPendiente");

}


const importeCompra = q.compra_id != null
    ? Number(q.precio_final_compra)
    : 50;

const importeTexto = Number.isFinite(importeCompra)
    ? "$" + importeCompra.toLocaleString("es-MX", {
        minimumFractionDigits: 0,
        maximumFractionDigits: 2
    })
    : "No disponible";

const detalleImporte = q.compra_id != null
    ? `${importeTexto} (compra de ${q.cantidad_compra} quiniela(s))`
    : importeTexto;

    const esPromocion = q.es_promocion === true;

    // ==========================================
// CONTROL DE RECORDATORIOS POR COMPRA
// ==========================================

const claveRecordatorio = q.compra_id != null
    ? `compra-${q.compra_id}`
    : `envio-${q.envio_id}`;

const quinielasRecordatorio = q.compra_id != null
    ? data.quinielas.filter(item =>
        String(item.compra_id) === String(q.compra_id)
    )
    : [q];

const compraPendienteCompleta =
    quinielasRecordatorio.length === (
        q.compra_id != null
            ? Number(q.cantidad_compra)
            : 1
    ) &&
    quinielasRecordatorio.every(item =>
        String(item.estado_pago || "")
            .trim()
            .toLowerCase() === "pendiente"
    );

const mostrarWhatsApp =
    estado === "pendiente" &&
    compraPendienteCompleta &&
    !recordatoriosMostrados.has(claveRecordatorio);

if (mostrarWhatsApp) {

    recordatoriosMostrados.add(claveRecordatorio);

}

const cantidadEliminar = esPromocion
    ? Number(q.cantidad_compra)
    : 1;

const importeEliminar = esPromocion
    ? Number(q.precio_final_compra)
    : 50;


            fila.innerHTML = `
    <td>${q.nombre}</td>

    <td>${q.telefono}</td>

    <td>${fecha.toLocaleString("es-MX")}</td>

    <td>${detalleImporte}</td>

   <td>

    <div class="estadoCobranzaContenedor">

        <span class="estado ${estado}
            ${estado !== "pagado" && prioridad.nivel === "atrasado"
                ? "estadoAtrasado"
                : ""}
            ${estado !== "pagado" && prioridad.nivel === "urgente"
                ? "estadoUrgente"
                : ""}">

            ${estado === "pagado"
                ? "Pagado"
                : prioridad.etiqueta}

        </span>

        ${mostrarWhatsApp ? `

            <button
                type="button"
                class="btnWhatsAppCobranza"
                title="Enviar recordatorio por WhatsApp"
                aria-label="Enviar recordatorio por WhatsApp"
            >

                <svg viewBox="0 0 24 24"
                     xmlns="http://www.w3.org/2000/svg">

                    <path d="M17.472 14.382c-.297-.149-.88-.436-1.017-.485-.136-.05-.235-.075-.334.074-.099.149-.384.485-.471.584-.087.099-.173.112-.322.037-.149-.074-.628-.231-1.196-.738-.442-.394-.741-.881-.828-1.03-.087-.149-.009-.229.065-.303.067-.067.149-.173.223-.26.075-.087.1-.149.149-.248.05-.099.025-.186-.012-.26-.037-.075-.334-.805-.458-1.103-.12-.29-.243-.25-.334-.255-.087-.004-.186-.005-.285-.005s-.26.037-.396.186c-.136.149-.52.508-.52 1.24s.533 1.439.607 1.538c.074.099 1.049 1.601 2.541 2.245.355.153.632.244.848.312.356.113.68.097.936.059.285-.043.88-.36 1.004-.707.124-.347.124-.644.087-.707-.037-.062-.136-.099-.285-.173z"/>

                    <path d="M12.04 2a9.95 9.95 0 0 0-8.62 14.92L2 22l5.23-1.37A9.96 9.96 0 1 0 12.04 2zm0 18.22a8.25 8.25 0 0 1-4.2-1.15l-.3-.18-3.1.81.83-3.02-.2-.31a8.28 8.28 0 1 1 6.97 3.85z"/>

                </svg>

            </button>

        ` : ""}

    </div>

    ${estado !== "pagado"
        ? `<span class="tiempoCobranza">
                ${prioridad.tiempo}
           </span>`
        : ""}

</td>

<td>

    <div class="accionesQuiniela">

        <button
            class="btnEstado ${estado === "pendiente" ? "btnPagado" : "btnPendiente"}"
            data-envio="${q.envio_id}"
        >

            ${estado === "pendiente"
                ? "✔ Marcar pagado"
                : "↩ Marcar pendiente"}

        </button>

        <button
            class="btnEliminar"
            type="button"
        >

            ${esPromocion
                ? "🗑 Eliminar promoción"
                : "🗑 Eliminar quiniela"}

        </button>

    </div>

</td>

    
`;

            tabla.appendChild(fila);

            if (estado === "pendiente") {

    aplicarColorCobranza(fila, prioridad);

}


            // Activar recordatorio de cobranza.
const botonWhatsApp = fila.querySelector(
    ".btnWhatsAppCobranza"
);

if (botonWhatsApp) {

    botonWhatsApp.addEventListener("click", () => {

        enviarRecordatorioCobranza(q, jornada);

    });

}

            const boton = fila.querySelector(".btnEstado");


// ==========================================
// 🗑️ ELIMINAR QUINIELA O PROMOCIÓN
// ==========================================

const botonEliminar = fila.querySelector(".btnEliminar");

botonEliminar.addEventListener("click", () => {

    modalTitulo.textContent = esPromocion
        ? "🗑️ Eliminar promoción"
        : "🗑️ Eliminar quiniela";

    btnConfirmar.textContent = "Eliminar";
    btnConfirmar.classList.add("eliminacion");

    const importeFormateado =
        importeEliminar.toLocaleString("es-MX", {
            minimumFractionDigits: 0,
            maximumFractionDigits: 2
        });

    
modalMensaje.replaceChildren();

const pregunta = document.createElement("div");
pregunta.className = "modalPregunta";
pregunta.textContent = esPromocion
    ? "¿Deseas eliminar esta promoción completa?"
    : "¿Deseas eliminar esta quiniela?";

modalMensaje.appendChild(pregunta);

const detalles = document.createElement("div");
detalles.className = "modalDetalles";

const datos = [
    ["👤 Participante", q.nombre],
    ["🎟️ Quinielas", cantidadEliminar],
    ["💰 Importe", `$${importeFormateado} MXN`],
    ["📋 Estado", q.estado_pago]
];

datos.forEach(([etiqueta, valor], indice) => {

    const renglon = document.createElement("div");
    renglon.className = "modalDetalleFila";

    const titulo = document.createElement("span");
    titulo.textContent = etiqueta;

    const contenido = document.createElement("strong");
    contenido.textContent = valor;

    if (indice === 2) {
        contenido.classList.add("modalImporte");
    }

    if (indice === 3) {
        contenido.classList.add(
            estado === "pagado"
                ? "modalEstadoPagado"
                : "modalEstadoPendiente"
        );
    }

    renglon.append(titulo, contenido);
    detalles.appendChild(renglon);

});

modalMensaje.appendChild(detalles);

const informacion = document.createElement("div");
informacion.className = "modalInformacion";

informacion.textContent = esPromocion
    ? `Se eliminarán las ${cantidadEliminar} quinielas de esta promoción. Las demás compras se conservarán.`
    : "Solo se eliminará la quiniela seleccionada. Las demás se conservarán.";

modalMensaje.appendChild(informacion);

if (estado === "pagado") {

    const avisoPago = document.createElement("div");
    avisoPago.className = "modalAdvertencia";
    avisoPago.textContent =
        "⚠️ Eliminar no genera una devolución de dinero.";

    modalMensaje.appendChild(avisoPago);

}

const advertencia = document.createElement("div");
advertencia.className = "modalAdvertencia";
advertencia.textContent =
    "⚠️ Esta acción no se puede deshacer.";

modalMensaje.appendChild(advertencia);


    modal.style.display = "flex";

    accionPendiente = async () => {

        try {

            const resp = await fetch("/admin/eliminar-quiniela", {

                method: "POST",

                headers: {
                    "Content-Type": "application/json"
                },

                body: JSON.stringify({
                    envio_id: q.envio_id,
                    jornada: jornada
                })

            });

            const resultado = await resp.json();

            if (resp.ok && resultado.ok) {

                modal.style.display = "none";

                alert(
                    "✅ " + resultado.mensaje +
                    "\n\nQuinielas eliminadas: " +
                    resultado.eliminadas
                );

                await cargarQuinielas(jornada);

            } else {

                alert(
                    resultado.error ||
                    "No se pudo eliminar la quiniela."
                );

            }

        } catch (error) {

            console.error(error);

            alert("Error de conexión al eliminar la quiniela.");

        }

    };

});



boton.addEventListener("click", async () => {

    modalTitulo.textContent = "💰 Confirmar cambio";

    btnConfirmar.textContent = "Confirmar";

    btnConfirmar.classList.remove("eliminacion");

    const accion =
    estado === "pendiente"
        ? "marcar como PAGADO"
        : "marcar como PENDIENTE";


const esCompraMultiple =
    q.compra_id != null &&
    Number(q.cantidad_compra) > 1;

if (esCompraMultiple) {

    const importe = Number(q.precio_final_compra);

    const importeFormateado = importe.toLocaleString("es-MX", {
        minimumFractionDigits: 0,
        maximumFractionDigits: 2
    });

    modalMensaje.textContent =
        `¿Deseas ${accion} la compra completa de ${q.nombre}?\n\n` +
        `🎟️ Quinielas: ${q.cantidad_compra}\n` +
        `💰 Importe total: $${importeFormateado} MXN\n\n` +
        `Este cambio afectará a todas las quinielas de esta compra.`;

} else {

    modalMensaje.textContent =
        `¿Deseas ${accion} la quiniela de ${q.nombre}?`;

}

modal.style.display = "flex";

accionPendiente = async () => {

    try{

        const resp = await fetch("/admin/cambiar-estado",{

            method:"POST",

            headers:{
                "Content-Type":"application/json"
            },

            body:JSON.stringify({

                envio_id:q.envio_id

            })

        });

        const resultado = await resp.json();

        if(resultado.ok){

            modal.style.display = "none";

            cargarQuinielas(jornada);

        }else{

            alert(resultado.error);

        }

    }catch(error){

        console.error(error);

        alert("Error al cambiar el estado.");

    }

};

return;

});

        });

        aplicarFiltrosCobranza();

    }catch(error){

        console.error(error);

    }

}

// ===============================

jornadaSelect.addEventListener("change",()=>{

    cargarQuinielas(jornadaSelect.value);

});

// ==========================================
// ACTUALIZAR SEMÁFORO AUTOMÁTICAMENTE
// ==========================================


let actualizandoSemaforo = false;

async function actualizarSemaforoCobranza() {

    if (actualizandoSemaforo) return;

    const jornada = jornadaSelect.value;

    if (
        !jornada ||
        String(jornadaResumenCobranza) !== String(jornada)
    ) return;

    actualizandoSemaforo = true;

    try {

        const cierreActual =
            await obtenerCierreCobranza(jornada);

        // Evitar actualizar una jornada diferente.
        if (
            String(jornadaSelect.value) !== String(jornada) ||
            String(jornadaResumenCobranza) !== String(jornada)
        ) return;

        fechaCierreCobranza = cierreActual;

        const filas = tabla.querySelectorAll(
            "tr.filaPendiente"
        );

        filas.forEach(fila => {

            fila.dataset.fechaCierre =
                fechaCierreCobranza || "";

            const prioridad = obtenerPrioridadCobranza(
                fechaCierreCobranza
            );

            aplicarColorCobranza(fila, prioridad);

        });

        aplicarFiltrosCobranza();

        actualizarResumenCobranza();

    } catch (error) {

        console.error(
            "Error actualizando cobranza:",
            error
        );

    } finally {

        actualizandoSemaforo = false;

    }

}

// ==========================================
// FILTROS RÁPIDOS DE COBRANZA
// ==========================================

function aplicarFiltrosCobranza() {

    const texto = buscador.value.trim().toLowerCase();

    const filas = tabla.querySelectorAll("tr");

    filas.forEach(fila => {

        const nombre = (fila.cells[0]?.textContent || "")
            .toLowerCase();

        const telefono = (fila.cells[1]?.textContent || "")
            .toLowerCase();

        const coincideBusqueda =
            nombre.includes(texto) ||
            telefono.includes(texto);

        const esPagado =
            fila.classList.contains("filaPagado");

        const esPendiente =
            fila.classList.contains("filaPendiente");

        let coincideEstado = true;

        if (filtroCobranzaActual === "pagado") {

    coincideEstado = esPagado;

} else if (filtroCobranzaActual === "pendiente") {

    coincideEstado = esPendiente;

} else if (filtroCobranzaActual === "urgente") {

    coincideEstado = esPendiente && (

        fila.classList.contains("filaUrgente") ||

        fila.classList.contains("filaVencida")

    );

}

        fila.style.display =
            coincideBusqueda && coincideEstado
                ? ""
                : "none";

    });

}

buscador.addEventListener("input", aplicarFiltrosCobranza);

document.querySelectorAll(".filtroCobranza")
    .forEach(boton => {

        boton.addEventListener("click", () => {

            filtroCobranzaActual = boton.dataset.filtro;

            document.querySelectorAll(".filtroCobranza")
                .forEach(item => {
                    item.classList.remove("activo");
                });

            boton.classList.add("activo");

            aplicarFiltrosCobranza();

        });

    });

btnCancelar.addEventListener("click", () => {

    if (btnConfirmar.disabled) return;

    modal.style.display = "none";

    accionPendiente = null;

});

btnConfirmar.addEventListener("click", async () => {

    if (!accionPendiente || btnConfirmar.disabled) return;

    const accion = accionPendiente;

    accionPendiente = null;

    btnConfirmar.disabled = true;
    btnCancelar.disabled = true;

    const textoOriginal = btnConfirmar.textContent;

    btnConfirmar.textContent = "Procesando...";

    try {

        await accion();

    } finally {

        btnConfirmar.disabled = false;
        btnCancelar.disabled = false;

        btnConfirmar.textContent = textoOriginal;

        modal.style.display = "none";

    }

});

cargarJornadas();

// Actualizar prioridades cada minuto.
setInterval(actualizarSemaforoCobranza, 60000);