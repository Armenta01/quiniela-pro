const jornadaSelect = document.getElementById("jornadaSelect");
const tabla = document.getElementById("tablaQuinielas");
const buscador = document.getElementById("buscar");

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

// ===============================
// CARGAR QUINIELAS
// ===============================

async function cargarQuinielas(jornada){

    try{

        const resp = await fetch(`/admin/estado-quinielas?jornada=${jornada}`);
        const data = await resp.json();

        tabla.innerHTML = "";

        const total = data.quinielas.length;

const pagados = data.quinielas.filter(
    q => q.estado_pago.trim().toLowerCase() === "pagado"
).length;

const pendientes = total - pagados;


const costoQuiniela = 50;

// Evitar sumar varias veces una misma compra.
const comprasContabilizadas = new Set();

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
            

            const fecha = new Date(q.fecha_envio);

            const estado = q.estado_pago.trim().toLowerCase();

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
        <span class="estado ${estado}">
           ${q.estado_pago}
        </span>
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

    }catch(error){

        console.error(error);

    }

}

// ===============================

jornadaSelect.addEventListener("change",()=>{

    cargarQuinielas(jornadaSelect.value);

});

buscador.addEventListener("keyup",()=>{

    const texto = buscador.value.toLowerCase();

    const filas = tabla.querySelectorAll("tr");

    filas.forEach(fila=>{

        const contenido = fila.innerText.toLowerCase();

        fila.style.display =
            contenido.includes(texto)
                ? ""
                : "none";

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