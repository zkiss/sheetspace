package com.sheetspace

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class FunctionReferenceBindingsTest {
    private val first = SheetDocument(SheetId("first"), name = "First", content = TabularContent(listOf(RowId("r1"), RowId("r2")), listOf(ColumnId("c1"), ColumnId("c2")), emptyMap()), columnNames = mapOf("c2" to "Unit cost"))
    private val target = SheetDocument(SheetId("target"), name = "Other sheet", content = TabularContent(listOf(RowId("t1")), listOf(ColumnId("t2")), emptyMap()))
    private val workbook = emptyWorkbookState().addSheet(first).addSheet(target)

    @Test
    fun `parameters and quoted content are left alone while cell identities are bound`() {
        val definition = CustomFunction("f", listOf(CustomFunctionParameter("x", "int")), "=@x+@A[1]+@'Other sheet'!A[1]+\"@A[1]\"")
        assertEquals("=@x+@c1[r1]+@target!t2[t1]+\"@A[1]\"", bindFunctionBody(workbook, first.id, definition))
    }

    @Test
    fun `named and positional endpoints persist the same canonical strings as cells`() {
        val definition = CustomFunction("f", emptyList(), "=SUM(@A[#2]:\$'Unit cost')+@'Unit cost'[1]+@B[1]")
        val binding = bindFunctionBody(workbook, first.id, definition)
        assertEquals("=SUM(@c1[#2]:\$~n00630032~00630032)+@~00630032~00630032[00720031]+${StoredFormulaCodec.escape("@B[1]")}", binding)
    }

    @Test
    fun `model properties and function parameters retain separate identities`() {
        val bound = first.copy(modelId = "model", modelColumnBindings = mapOf("prop" to ColumnId("c1")))
        val model = DataModel("model", "Model", listOf(ManualModelColumn("prop", "Value", ModelColumnType.INT)))
        val context = workbook.replaceSheet(bound).copy(dataModels = mapOf(model.id to model))
        val definition = CustomFunction("f", listOf(CustomFunctionParameter("Value", "int")), "=@Value+@Value[1]+@A[1]")
        assertEquals("=@Value+@~00700072006f0070~00630031[00720031]+${StoredFormulaCodec.escape("@A[1]")}", bindFunctionBody(context, first.id, definition))
    }

    @Test
    fun `unsupported and incomplete references cannot silently gain stored identities`() {
        fun bind(body: String) = bindFunctionBody(workbook, first.id, CustomFunction("f", emptyList(), body))
        val references = listOf("@Z[1]", "@Unknown", "@A[999]", "@A[2147483648]", "@B[1]", "@'No name'[1]")
        references.forEach { reference -> assertEquals("=${StoredFormulaCodec.escape(reference)}", bind("=$reference")) }
        assertEquals("=~{007e}{abcd}+${StoredFormulaCodec.escape("@")}", bind("=~{abcd}+@"))
        assertEquals("=ANY${StoredFormulaCodec.escape("@")}A[1]", bind("=ANY@A[1]"))
        assertEquals("=ANY @c1[r1]", bind("=ANY @A[1]"))
        assertEquals("=${StoredFormulaCodec.escape("@")}A[1]suffix", bind("=@A[1]suffix"))
        assertEquals("=${StoredFormulaCodec.escape("@")}A[1] ${StoredFormulaCodec.escape("@")}A[1]", bind("=@A[1] @A[1]"))
        assertEquals("=${StoredFormulaCodec.escape("@")}Nope1[1]", bind("=@Nope1[1]"))
        assertEquals("=\"a\"\"@A[1]\"+@c1[r2]", bind("=\"a\"\"@A[1]\"+@A[2]"))
        assertEquals("=@target!t2[t1]", bind("=@'Other sheet' ! A[1]"))
        assertEquals("=@c1[#9999999999]", bind("=@A[#9999999999]"))
        assertEquals("=@c1[r1]", bind("=@%A[1]"))
    }

    @Test
    fun `unknown references stay opaque and unchanged references survive an edit`() {
        val declaration = CustomFunction("f", emptyList(), "=@A[1]+@Missing!A[1]+@A[1]")
        val binding = bindFunctionBody(workbook, first.id, declaration)
        val row = RowId("new")
        val moved = workbook.replaceSheet(first.copy(content = TabularContent(listOf(row) + first.tabularContent.rows, first.tabularContent.columns, emptyMap())))
        val next = declaration.copy(body = "=@Missing!A[1]+@A[1]+@A[2]")
        val edited = FunctionAdmission.reconcileBinding(moved, first.id, declaration, binding, next)
        assertEquals("=${StoredFormulaCodec.escape("@Missing!A[1]")}+@c1[r1]+@c1[r1]", edited)
        assertTrue(binding.contains(StoredFormulaCodec.escape("@Missing!A[1]")))
    }
}
