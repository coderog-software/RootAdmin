package provider

import (
	"context"
	"fmt"

	"github.com/hashicorp/terraform-plugin-framework/datasource"
	"github.com/hashicorp/terraform-plugin-framework/datasource/schema"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/coderog-software/rootadmin/terraform-provider/internal/client"
)

type serverDataSource struct{ c *client.Client }

func newServerDataSource() datasource.DataSource { return &serverDataSource{} }

type serverModel struct {
	ID       types.String `tfsdk:"id"`
	Name     types.String `tfsdk:"name"`
	Status   types.String `tfsdk:"status"`
	Hostname types.String `tfsdk:"hostname"`
}

func (d *serverDataSource) Metadata(_ context.Context, req datasource.MetadataRequest, resp *datasource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_server"
}

func (d *serverDataSource) Schema(_ context.Context, _ datasource.SchemaRequest, resp *datasource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "Looks up an enrolled server by name or id (needs the servers:read scope).",
		Attributes: map[string]schema.Attribute{
			"id":       schema.StringAttribute{Optional: true, Computed: true},
			"name":     schema.StringAttribute{Optional: true, Computed: true},
			"status":   schema.StringAttribute{Computed: true},
			"hostname": schema.StringAttribute{Computed: true},
		},
	}
}

func (d *serverDataSource) Configure(_ context.Context, req datasource.ConfigureRequest, resp *datasource.ConfigureResponse) {
	d.c = clientFrom(req.ProviderData, &resp.Diagnostics)
}

func (d *serverDataSource) Read(ctx context.Context, req datasource.ReadRequest, resp *datasource.ReadResponse) {
	var m serverModel
	resp.Diagnostics.Append(req.Config.Get(ctx, &m)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if m.ID.IsNull() == m.Name.IsNull() {
		resp.Diagnostics.AddError("Pick a server", "Set exactly one of id or name.")
		return
	}
	var servers []client.Server
	if err := d.c.Get(ctx, "/servers", &servers); err != nil {
		resp.Diagnostics.AddError("Could not list servers", err.Error())
		return
	}
	for _, s := range servers {
		if s.ID == m.ID.ValueString() || (!m.Name.IsNull() && s.Name == m.Name.ValueString()) {
			m.ID = types.StringValue(s.ID)
			m.Name = types.StringValue(s.Name)
			m.Status = types.StringValue(s.Status)
			m.Hostname = optString(s.Hostname)
			resp.Diagnostics.Append(resp.State.Set(ctx, m)...)
			return
		}
	}
	resp.Diagnostics.AddError("Server not found", fmt.Sprintf("No server with id %q or name %q.", m.ID.ValueString(), m.Name.ValueString()))
}
