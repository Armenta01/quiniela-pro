// ==========================================
// COPIAR DATOS BANCARIOS
// ==========================================

async function copiarTexto(texto, boton) {

    const textoOriginal = boton.innerHTML;

    boton.disabled = true;

    try {

        await navigator.clipboard.writeText(texto);

        boton.innerHTML = `
            <i data-lucide="check-circle"></i>
            Copiado correctamente
        `;

    } catch (error) {

        console.error("Error al copiar:", error);

        boton.innerHTML = `
            <i data-lucide="circle-alert"></i>
            No se pudo copiar
        `;

    }

    if (window.lucide) {

        lucide.createIcons();

    }

    setTimeout(() => {

        boton.innerHTML = textoOriginal;

        boton.disabled = false;

        if (window.lucide) {

            lucide.createIcons();

        }

    }, 2000);

}

// ==========================================
// BANCOPPEL
// ==========================================

function copiarBanCoppel(btn) {

    const datos = document
        .getElementById("banClabe")
        .textContent.trim();

    copiarTexto(datos, btn);

}

// ==========================================
// MERCADO PAGO
// ==========================================

function copiarMercadoPago(btn) {

    const datos = document
        .getElementById("mpClabe")
        .textContent.trim();

    copiarTexto(datos, btn);

}

// ==========================================
// ENVIAR COMPROBANTE
// ==========================================

document
    .getElementById("btnEnviarComprobante")
    .addEventListener("click", () => {

        window.open(
            "https://wa.me/524531336012",
            "_blank",
            "noopener,noreferrer"
        );

    });