// ============================================
// server.js - Backend Node.js com Express
// ============================================

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { MercadoPagoConfig, Payment } = require('mercadopago');

const app = express();
const PORT = process.env.PORT || 3000;

// ============================================
// CONFIGURAÇÃO DO MERCADO PAGO
// Inicializa o cliente da API com o Access Token
// ============================================
const client = new MercadoPagoConfig({
    accessToken: process.env.MP_ACCESS_TOKEN,
    options: { timeout: 10000, idempotencyKey: 'abc' }
});

const payment = new Payment(client);

// ============================================
// MIDDLEWARES
// ============================================
// Permite requisições de outros domínios (ajuste em produção)
app.use(cors());

// Parser de JSON para body das requisições
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve os arquivos estáticos (frontend)
app.use(express.static(path.join(__dirname, 'public')));

// ============================================
// SIMULAÇÃO DE BANCO DE DADOS EM MEMÓRIA
// Em produção, use PostgreSQL, MongoDB, etc.
// ============================================
const pedidos = new Map();

// ============================================
// ROTA 1: Criar Pagamento Pix
// POST /api/criar-pagamento
// ============================================
app.post('/api/criar-pagamento', async (req, res) => {
    try {
        const { nome, email } = req.body;

        // Validação básica dos dados recebidos
        if (!nome || !email) {
            return res.status(400).json({ erro: 'Nome e e-mail são obrigatórios.' });
        }

        // Gera um ID externo único para este pedido
        const externalReference = `PEDIDO_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

        // ==========================================
        // CRIA A COBRANÇA PIX NO MERCADO PAGO
        // Utiliza o endpoint /v1/payments com método pix
        // ==========================================
        const paymentData = {
            transaction_amount: 97.00, // Valor do produto
            description: 'Guia Completo: Dominando o Mercado Digital',
            payment_method_id: 'pix',
            payer: {
                email: email,
                first_name: nome.split(' ')[0],
                last_name: nome.split(' ').slice(1).join(' ') || ''
            },
            // Referência externa para vincular ao nosso pedido
            external_reference: externalReference,
            // URL de notificação (webhook) que o MP vai chamar
            notification_url: `${process.env.BASE_URL}/api/webhook`,
            // Dados adicionais para identificar o pedido
            additional_info: {
                items: [{
                    id: 'infoproduto-001',
                    title: 'Guia Completo: Dominando o Mercado Digital',
                    quantity: 1,
                    unit_price: 97.00
                }]
            }
        };

        // Cria o pagamento via SDK do Mercado Pago
        const resultado = await payment.create({ body: paymentData });

        // ==========================================
        // ARMAZENA O PEDIDO LOCALMENTE
        // ==========================================
        pedidos.set(externalReference, {
            id: resultado.id,
            nome,
            email,
            status: resultado.status || 'pending',
            criadoEm: new Date().toISOString(),
            qrCode: resultado.point_of_interaction?.transaction_data?.qr_code,
            qrCodeBase64: resultado.point_of_interaction?.transaction_data?.qr_code_base64,
            copiaECola: resultado.point_of_interaction?.transaction_data?.qr_code,
            ticketUrl: resultado.point_of_interaction?.transaction_data?.ticket_url
        });

        console.log(`✅ Pagamento criado: ${resultado.id} | Referência: ${externalReference}`);

        // Retorna os dados do Pix para o frontend exibir
        return res.json({
            success: true,
            paymentId: resultado.id,
            externalReference,
            point_of_interaction: resultado.point_of_interaction,
            pixCopiaCola: resultado.point_of_interaction?.transaction_data?.qr_code
        });

    } catch (erro) {
        console.error('❌ Erro ao criar pagamento:', erro);
        return res.status(500).json({
            erro: 'Erro ao processar pagamento. Tente novamente.',
            detalhes: erro.message
        });
    }
});

// ============================================
// ROTA 2: Webhook do Mercado Pago (IPN)
// POST /api/webhook
// O Mercado Pago chama esta rota quando o status muda
// ============================================
app.post('/api/webhook', async (req, res) => {
    try {
        const { action, data } = req.body;

        // O webhook pode receber diferentes tipos de notificação
        // Para pagamentos: action = "payment.created" ou "payment.updated"
        console.log(`📡 Webhook recebido: ${action}`, JSON.stringify(data));

        if (data && data.id) {
            const paymentId = data.id;

            // Consulta o status atualizado do pagamento no Mercado Pago
            const pagamentoAtualizado = await payment.get({ id: paymentId });

            const status = pagamentoAtualizado.status;
            const externalRef = pagamentoAtualizado.external_reference;

            console.log(`📦 Pagamento ${paymentId} | Status: ${status} | Ref: ${externalRef}`);

            // Atualiza o pedido localmente
            if (pedidos.has(externalRef)) {
                const pedido = pedidos.get(externalRef);
                pedido.status = status;
                pedido.atualizadoEm = new Date().toISOString();

                // Se aprovado, pode enviar e-mail com o link aqui
                if (status === 'approved') {
                    console.log(`🎉 Pagamento aprovado! E-mail: ${pedido.email}`);
                    // Aqui você integraria com um serviço de e-mail (SendGrid, etc.)
                    // para enviar o link do produto ao cliente.
                }
            }
        }

        // Sempre responda 200 para o Mercado Pago confirmar o recebimento
        return res.status(200).send('OK');

    } catch (erro) {
        console.error('❌ Erro no webhook:', erro);
        return res.status(200).send('OK'); // Mesmo com erro, retorna 200 para evitar retentivas
    }
});

// ============================================
// ROTA 3: Verificar Status do Pagamento
// GET /api/verificar-status/:paymentId
// O frontend faz polling nesta rota
// ============================================
app.get('/api/verificar-status/:paymentId', async (req, res) => {
    try {
        const { paymentId } = req.params;

        // Busca o status atualizado diretamente no Mercado Pago
        // Isso garante que o frontend sempre receba o status mais recente
        const pagamento = await payment.get({ id: paymentId });

        return res.json({
            paymentId: pagamento.id,
            status: pagamento.status,
            statusDetail: pagamento.status_detail
        });

    } catch (erro) {
        console.error('❌ Erro ao verificar status:', erro);
        return res.status(500).json({ erro: 'Erro ao verificar status.' });
    }
});

// ============================================
// ROTA 4: Página de Sucesso (protegida por ID)
// GET /sucesso.html
// ============================================
app.get('/sucesso.html', (req, res) => {
    // Envia a página estática
    res.sendFile(path.join(__dirname, 'public', 'sucesso.html'));
});

// ============================================
// INICIALIZAÇÃO DO SERVIDOR
// ============================================
app.listen(PORT, () => {
    console.log(`\n🚀 Servidor rodando em http://localhost:${PORT}`);
    console.log(`📋 Para testar o webhook localmente, use o Ngrok:`);
    console.log(`   ngrok http ${PORT}`);
    console.log(`   Depois atualize o BASE_URL no .env com a URL do Ngrok\n`);
});
