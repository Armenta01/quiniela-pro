
let usuarios = [];
let jornadaActual = null;
let estadoJornada = null;
let seleccionados = new Set();

let cargando = false;
let ocupado = false;
let avisoTimer;

const $ = id => document.getElementById(id);

const iconos = () => window.lucide?.createIcons();


// ==========================================
// CONSULTAS AL SERVIDOR
// ==========================================

async function api(url, opciones = {}) {

    const res = await fetch(url, {
        cache: 'no-store',
        credentials: 'same-origin',
        ...opciones
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
        throw new Error(
            data.error ||
            'No fue posible consultar el servidor.'
        );
    }

    return data;
}


function post(url, body = {}) {

    return api(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
    });

}


// ==========================================
// NOTIFICACIONES
// ==========================================

function aviso(texto, error = false) {

    $('toastTexto').textContent = texto;

    $('toast').classList.toggle('error', error);

    $('toast').classList.add('mostrar');

    clearTimeout(avisoTimer);

    avisoTimer = setTimeout(() => {

        $('toast').classList.remove('mostrar');

    }, 5000);

}


// ==========================================
// MODAL DE CONFIRMACIÓN
// ==========================================

function confirmar(titulo, texto) {

    const modal = $('modalConfirmacion');

    $('modalTitulo').textContent = titulo;
    $('modalMensaje').textContent = texto;

    modal.returnValue = 'cancelar';

    return new Promise(resolve => {

        modal.addEventListener('close', () => {

            resolve(modal.returnValue === 'aceptar');

        }, { once: true });

        modal.showModal();

    });

}


// ==========================================
// ESTADO DE LA JORNADA
// ==========================================

function puedeAvisar() {

    return !!estadoJornada?.tiene_partidos &&
        !estadoJornada.bloqueada;

}


// ==========================================
// SELECCIÓN MÚLTIPLE
// ==========================================

function actualizarSeleccion() {

    $('contadorSeleccion').textContent =
        seleccionados.size + ' seleccionados';

    $('barraSeleccion').hidden =
        seleccionados.size === 0;

    [
        'btnQuitarSeleccion',
        'btnEliminarSeleccion',
        'btnCancelarSeleccion'

    ].forEach(id => {

        $(id).disabled = ocupado || cargando;

    });

}


function actualizarControles() {

    [
        'btnActualizar',
        'btnReiniciar'

    ].forEach(id => {

        $(id).disabled = ocupado || cargando;

    });

    actualizarSeleccion();

    document.querySelectorAll('.btn-wa')
        .forEach(b => {

            b.disabled =
                ocupado ||
                cargando ||
                !puedeAvisar() ||
                b.dataset.enviado === 'true';

        });

    document.querySelectorAll('.r-check')
        .forEach(b => {

            b.disabled = ocupado || cargando;

        });

}


// ==========================================
// MOSTRAR PARTICIPANTES
// ==========================================

function renderizar() {

    // Contar teléfonos únicos.

    const telefonos = new Set(
        usuarios.map(u => u.telefono)
    );

    const pendientes = new Set(
        usuarios
            .filter(u => !u.recordatorio_enviado)
            .map(u => u.telefono)
    );

    const avisados = new Set(
        usuarios
            .filter(u => u.recordatorio_enviado)
            .map(u => u.telefono)
    );

    $('cantidad').textContent = telefonos.size;

    $('cantidadPendientes').textContent =
        pendientes.size;

    $('cantidadAvisados').textContent =
        avisados.size;


    // Buscador por nombre y teléfono.

    const busqueda = $('buscar')
        .value.trim().toLowerCase();

    const digitos = busqueda.replace(/[^0-9]/g, '');

    const filtro = $('filtroEstado').value;

    const lista = $('lista');

    lista.replaceChildren();


    const visibles = usuarios.filter(u => {

        const coincide =
            String(u.nombre)
                .toLowerCase()
                .includes(busqueda) ||

            (
                digitos &&
                u.telefono.includes(digitos)
            );

        return coincide && (

            filtro === 'todos' ||

            (
                filtro === 'pendientes' &&
                !u.recordatorio_enviado
            ) ||

            (
                filtro === 'avisados' &&
                u.recordatorio_enviado
            )

        );

    });


    $('resultadoBusqueda').textContent =
        visibles.length +
        ' de ' +
        usuarios.length +
        ' registros';


    // Estado vacío.

    if (!visibles.length) {

        const vacio = document.createElement('div');

        vacio.className = 'r-vacio';

        vacio.innerHTML = `
            <i data-lucide="inbox"></i>
            <strong>No hay registros para mostrar</strong>
        `;

        lista.append(vacio);

    }


    // Tarjetas de participantes.

    for (const u of visibles) {

        const id = String(u.id);

        const card = document.createElement('article');

        card.className = 'r-card';

        card.classList.toggle(
            'seleccionada',
            seleccionados.has(id)
        );

        card.innerHTML = `

            <input class="r-check" type="checkbox">

            <div class="r-avatar">

                <i data-lucide="user-round"></i>

            </div>

            <div class="r-datos">

                <h3 class="nombre"></h3>

                <div class="telefono">

                    <i data-lucide="phone"></i>

                    <span></span>

                </div>

                <span class="r-estado"></span>

            </div>

            <button type="button"
                    class="r-btn btn-wa">

                <i data-lucide="message-circle"></i>
                <span></span>

            </button>

        `;

        card.querySelector('.nombre').textContent =
            u.nombre;

        card.querySelector('.telefono span').textContent =
            u.telefono;


        // Selección mediante casillas.

        const check = card.querySelector('.r-check');

        check.setAttribute(
            'aria-label',
            'Seleccionar ' + u.nombre
        );

        check.checked = seleccionados.has(id);

        check.addEventListener('change', () => {

            if (check.checked) {

                seleccionados.add(id);

            } else {

                seleccionados.delete(id);

            }

            card.classList.toggle(
                'seleccionada',
                check.checked
            );

            actualizarSeleccion();

        });


        // Estado del aviso.

        const estado = card.querySelector('.r-estado');

        estado.classList.toggle(
            'avisado',
            u.recordatorio_enviado
        );

        estado.textContent = u.recordatorio_enviado
            ? 'Aviso preparado'
            : 'Pendiente';


        if (
            u.recordatorio_enviado &&
            u.fecha_recordatorio
        ) {

            const fecha = new Date(
                u.fecha_recordatorio
            );

            if (!Number.isNaN(fecha.getTime())) {

                estado.title = fecha.toLocaleString(
                    'es-MX',
                    {
                        timeZone: 'America/Mexico_City'
                    }
                );

            }

        }


        // Botón WhatsApp.

        const boton = card.querySelector('.btn-wa');

        boton.dataset.enviado =
            String(!!u.recordatorio_enviado);

        boton.querySelector('span').textContent =
            u.recordatorio_enviado
                ? 'Avisado'
                : 'WhatsApp';

        boton.onclick = () => enviarWhatsApp(u);

        lista.append(card);

    }

    actualizarControles();

    iconos();

}


// ==========================================
// CARGAR Y ACTUALIZAR RECORDATORIOS
// ==========================================

async function cargarRecordatorios() {

    if (cargando || ocupado) return;

    cargando = true;

    actualizarControles();

    try {

        const j = await api('/jornada-actual');

        const jornada = Number(j.jornada);

        if (
            !Number.isInteger(jornada) ||
            jornada <= 0
        ) {

            throw new Error(
                'No se encontró una jornada válida.'
            );

        }


        const [datos, estado] = await Promise.all([

            api(
                '/recordatorios?jornada=' +
                encodeURIComponent(jornada)
            ),

            api(
                '/limite?jornada=' +
                encodeURIComponent(jornada)
            )

        ]);


        if (!Array.isArray(datos)) {

            throw new Error('Respuesta inválida.');

        }


        if (jornadaActual !== jornada) {

            seleccionados.clear();

        }

        jornadaActual = jornada;

        estadoJornada = estado;

        usuarios = datos;


        // Retirar de la selección a quienes
        // ya registraron su quiniela.

        const ids = new Set(
            usuarios.map(u => String(u.id))
        );

        seleccionados = new Set(
            [...seleccionados].filter(id => ids.has(id))
        );


        $('semanaActual').textContent =
            'Semana ' + jornada;


        $('estadoJornada').textContent =
            !estado.tiene_partidos

                ? 'Aún no hay partidos registrados'

                : estado.bloqueada

                    ? 'Registro cerrado'

                    : 'Registro abierto';


        $('estadoJornada').classList.toggle(
            'abierto',
            puedeAvisar()
        );


        $('actualizacion').textContent =
            'Actualizado a las ' +

            new Date().toLocaleTimeString(
                'es-MX',
                {
                    timeZone: 'America/Mexico_City',
                    hour: '2-digit',
                    minute: '2-digit'
                }
            );


        renderizar();


    } catch (error) {

        estadoJornada = null;

        $('actualizacion').textContent =
            'No se pudo actualizar. Reintenta.';

        $('estadoJornada').textContent =
            'Sin conexión';

        $('estadoJornada').classList.remove('abierto');

        console.error(error);

    } finally {

        cargando = false;

        actualizarControles();

    }

}


// ==========================================
// CONSTRUIR MENSAJE DE WHATSAPP
// ==========================================

function construirMensaje(
    nombre,
    limite,
    promociones,
    jornada
) {

    let cierre =
        'Recuerda registrar tu quiniela a tiempo.';


    // Hora de cierre automática.

    if (limite) {

        const fecha = new Date(limite);

        if (!Number.isNaN(fecha.getTime())) {

            const tz = 'America/Mexico_City';

            const dia = d => d.toLocaleDateString(
                'es-MX',
                { timeZone: tz }
            );

            const hora = fecha.toLocaleTimeString(
                'es-MX',
                {
                    timeZone: tz,
                    hour: 'numeric',
                    minute: '2-digit'
                }
            );

            const cuando =
                dia(fecha) === dia(new Date())

                ? 'hoy'

                : 'el ' + fecha.toLocaleDateString(
                    'es-MX',
                    {
                        timeZone: tz,
                        day: 'numeric',
                        month: 'long'
                    }
                );


            cierre =
                '*Recuerda que cierra ' +
                cuando +
                ' a las ' +
                hora +
                '.*';

        }

    }


    // Promociones activas.

    const moneda = n => Number(n).toLocaleString(
        'es-MX',
        {
            style: 'currency',
            currency: 'MXN'
        }
    );

    const detalles = [];


    for (
        const p of
        Array.isArray(promociones) ? promociones : []
    ) {

        if (
            p.tipo === 'paquete' &&
            Number(p.cantidad_paquete) > 0 &&
            Number.isFinite(Number(p.precio_paquete))
        ) {

            detalles.push(

                '*' + p.nombre + '*\n' +

                p.cantidad_paquete +

                ' quinielas por ' +

                moneda(p.precio_paquete)

            );

        } else if (

            p.tipo === 'porcentaje' &&
            Number(p.descuento) > 0

        ) {

            detalles.push(

                '*' + p.nombre + '*\n' +

                p.descuento +

                '% de descuento' +

                (
                    Number(p.cantidad_min) > 1

                    ? ' al comprar ' +
                      p.cantidad_min +
                      ' quinielas o más'

                    : ''
                )

            );

        }

    }


    const promocion = detalles.length

        ? '\n\n*PROMOCIONES ACTIVAS*\n\n' +
          detalles.join('\n\n')

        : '';


    return (

        'Hola *' + nombre + '*.\n\n' +

        'Ya está disponible la semana ' +
        jornada +
        ' de *Quinielas El Inge*.\n\n' +

        cierre +

        promocion +

        '\n\nRegistra tus pronósticos aquí:\n' +

        'https://quinielasinge.com\n\n' +

        '¡Mucho éxito!'

    );

}


// ==========================================
// ENVIAR RECORDATORIO POR WHATSAPP
// ==========================================

async function enviarWhatsApp(usuario) {

    if (
        ocupado ||
        cargando ||
        !puedeAvisar() ||
        usuario.recordatorio_enviado
    ) return;


    // Abrir la ventana antes de consultar el servidor.

    const ventana = window.open(
        'about:blank',
        '_blank'
    );

    if (!ventana) {

        return aviso(
            'Permite las ventanas emergentes para abrir WhatsApp.',
            true
        );

    }

    ventana.opener = null;

    ocupado = true;

    actualizarControles();


    try {

        const promociones = await api(
            '/promociones/activas'
        ).catch(() => []);


        if (ventana.closed) {

            throw new Error(
                'Se cerró la ventana de WhatsApp.'
            );

        }


        // Verificación del número en tiempo real.
        // El servidor impide continuar si ya participó.

        const datos = await post(
            '/recordatorio/enviado',
            {
                id: usuario.id,
                jornada: jornadaActual
            }
        );


        if (!datos.ok) {

            throw new Error(
                'No se pudo preparar el recordatorio.'
            );

        }


        const mensaje = construirMensaje(

            datos.nombre,
            datos.limite,
            promociones,
            jornadaActual

        );


        ventana.location.replace(

            'https://wa.me/52' +

            datos.telefono +

            '?text=' +

            encodeURIComponent(mensaje)

        );


        aviso(
            'WhatsApp abierto. Envía el mensaje desde WhatsApp.'
        );


    } catch (error) {

        ventana.close();

        aviso(error.message, true);

    } finally {

        ocupado = false;

        await cargarRecordatorios();

    }

}


// ==========================================
// ACCIONES ADMINISTRATIVAS
// ==========================================

async function accionConfirmada(
    titulo,
    texto,
    ruta,
    datos = {}
) {

    if (ocupado || cargando) return;

    ocupado = true;

    actualizarControles();


    try {

        if (!(await confirmar(titulo, texto))) {

            return;

        }


        const respuesta = await post(ruta, datos);

        if (!respuesta.ok) {

            throw new Error(
                respuesta.error ||
                'No se completó la operación.'
            );

        }

        seleccionados.clear();

        aviso('Operación realizada correctamente.');


    } catch (error) {

        aviso(error.message, true);

    } finally {

        ocupado = false;

        actualizarControles();

        await cargarRecordatorios();

    }

}


// ==========================================
// EVENTOS
// ==========================================

$('btnActualizar').onclick = cargarRecordatorios;


$('buscar').addEventListener(
    'input',
    renderizar
);


$('filtroEstado').addEventListener(
    'change',
    renderizar
);


// Reiniciar únicamente las marcas de aviso.

$('btnReiniciar').onclick = () => accionConfirmada(

    'Reiniciar avisos',

    'Se borrarán las marcas de aviso, no los usuarios ni las quinielas. Quienes ya participaron seguirán fuera de la lista.',

    '/recordatorios/reiniciar'

);


// Cancelar selección.

$('btnCancelarSeleccion').onclick = () => {

    seleccionados.clear();

    renderizar();

};


// Ocultar participantes sin eliminar usuarios.

$('btnQuitarSeleccion').onclick = () => accionConfirmada(

    'Quitar de recordatorios',

    '¿Ocultar los ' +
    seleccionados.size +
    ' registros seleccionados? No se eliminarán sus datos.',

    '/recordatorios/quitar',

    {
        ids: [...seleccionados].map(Number)
    }

);


// Eliminar participantes definitivamente.

$('btnEliminarSeleccion').onclick = () => accionConfirmada(

    'Eliminar definitivamente',

    'Se eliminarán los ' +
    seleccionados.size +
    ' usuarios seleccionados y sus quinielas asociadas. Esta acción no se puede deshacer.',

    '/recordatorios/eliminar',

    {
        ids: [...seleccionados].map(Number)
    }

);


// ==========================================
// INICIAR Y ACTUALIZAR AUTOMÁTICAMENTE
// ==========================================

iconos();

cargarRecordatorios();


// Actualizar cada 15 segundos.

setInterval(() => {

    if (!document.hidden) {

        cargarRecordatorios();

    }

}, 15000);


// Actualizar al regresar de WhatsApp.

document.addEventListener(
    'visibilitychange',
    () => {

        if (!document.hidden) {

            cargarRecordatorios();

        }

    }
);
